#!/usr/bin/env bun
// Desktop E2E for the Dopame guest, driven by acdev's semantic tools.
//
// `acdev test --vm` stops at its automated login (see issue #1), so this
// adapter logs in through the real greeter over VNC, installs a GitHub Release
// package in the guest, and drives the app with acdev inspect/query/act/eval.
// It asserts real media files and real playback; it does not mock the app.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = process.env.VM_E2E_REPO || '0x00-Migration/app-yt-dlp-lora-sys'
const MEDIA = process.env.VM_E2E_MEDIA || 'http://10.0.2.2:8099'
const SLOW_MEDIA = process.env.VM_E2E_SLOW_MEDIA || 'http://10.0.2.2:8100'
const PASSWORD = process.env.ACDEV_VM_PASSWORD || 'dopame-dev'
const VNC = process.env.VNC_BIN || '/tmp/vncenv/bin/vncdotool'
const FFPROBE = process.env.VM_E2E_FFPROBE || 'ffprobe'
const WORK = process.env.VM_E2E_WORK || '/tmp/ytdlp-vm-e2e'
const EVIDENCE = process.env.VM_E2E_EVIDENCE || join(process.cwd(), 'evidence')
const GUEST_PKG = '/home/tester/.local/share/acde/packages/ytdlp'
const GUEST_DATA = '/home/tester/.local/share/acde/apps/ytdlp'

const args = process.argv.slice(2)
function flag(name, fallback = null) {
  const i = args.indexOf(name)
  return i === -1 ? fallback : (args[i + 1] ?? true)
}
const TAG = flag('--tag', 'v0.1.0')
const RUNS = Number(flag('--runs', '1'))
const SKIP_INSTALL = args.includes('--skip-install')
const PACKAGE = flag('--package', null)
const KEEP_VM = args.includes('--keep-vm')
const ONLY = flag('--only', null)
const RECORD = args.includes('--record')
const INSTALL = PACKAGE
  ? `package:${resolve(String(PACKAGE))}`
  : SKIP_INSTALL
    ? 'skip-install'
    : `release:${TAG}`

const env = { ...process.env, ACDEV_VM_TRANSPORT: process.env.ACDEV_VM_TRANSPORT || 'tcp' }
const log = (...a) => console.log(...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: opts.timeout ?? 120_000, env, ...opts })
  if (r.error) throw new Error(`${cmd} ${argv.join(' ')}: ${r.error.message}`)
  if (r.status !== 0 && !opts.allowFail) {
    throw new Error(`${cmd} ${argv.join(' ')} failed (${r.status}):\n${(r.stderr || r.stdout || '').slice(-1500)}`)
  }
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

const acdev = (argv, opts) => run('acdev', argv, opts)

function guest(script) {
  const file = join(WORK, `guest-${Date.now()}.sh`)
  writeFileSync(file, script)
  acdev(['vm', 'push', file, '/tmp/vm-e2e-step.sh'])
  const r = acdev(['vm', 'run', '--', 'sh', '/tmp/vm-e2e-step.sh'], { timeout: 180_000, allowFail: true })
  return r
}

function guestOut(script) {
  return guest(script).out
}

function vnc(...argv) {
  run(VNC, ['-s', '127.0.0.1', ...argv], { timeout: 30_000 })
}

async function ensureVm() {
  const status = acdev(['vm', 'status'], { allowFail: true }).out
  if (!/guest: running/.test(status)) {
    log('vm: starting')
    acdev(['vm', 'start', '--vnc', '--wait', '240'], { timeout: 360_000 })
  } else {
    log('vm: already running')
  }
  const ready = acdev(['vm', 'status'], { allowFail: true }).out
  if (!/ready/.test(ready)) throw new Error(`vm not ready:\n${ready}`)
}

function testerSession() {
  const out = guestOut('loginctl list-sessions --no-legend\n')
  const line = out.split('\n').find((l) => /\btester\b/.test(l) && /\bseat0\b/.test(l))
  return line ? line.trim() : null
}

async function vncLogin() {
  log('login: greeter over VNC')
  vnc('key', 'tab')
  await sleep(800)
  vnc('key', 'tab')
  await sleep(800)
  vnc('key', 'enter')
  await sleep(3000)
  vnc('type', PASSWORD)
  await sleep(800)
  vnc('key', 'enter')
  await sleep(8000)
}

async function ensureLogin() {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (testerSession()) {
      log('login: tester session present')
      acdev(['inspect', '--session', 'vm'], { timeout: 60_000 })
      return
    }
    await vncLogin()
  }
  throw new Error('login: no tester session after 3 VNC attempts')
}

async function restartSession() {
  const session = testerSession()
  if (session) {
    const id = session.split(/\s+/)[0]
    log(`session: terminating ${id}`)
    guest(`loginctl terminate-session ${id}\n`)
  }
  await sleep(3000)
  await ensureLogin()
}

function downloadRelease(tag) {
  const dir = join(WORK, 'release', tag)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  log(`release: downloading ${tag}`)
  run('gh', ['release', 'download', tag, '--repo', REPO, '--pattern', '*.zip*', '--dir', dir], {
    timeout: 600_000,
  })
  const zip = run('sh', ['-c', `ls "${dir}"/*.zip`]).out.trim()
  const sum = `${zip}.sha256`
  if (!existsSync(sum)) throw new Error(`release: missing ${sum}`)
  run('sh', ['-c', `cd "${dir}" && sha256sum -c "$(basename "${sum}")"`])
  const app = join(dir, 'app')
  rmSync(app, { recursive: true, force: true })
  mkdirSync(app, { recursive: true })
  run('unzip', ['-q', zip, '-d', app])
  if (!existsSync(join(app, 'package.json'))) throw new Error(`release: ${tag} has no package.json`)
  log(`release: ${tag} verified ${zip}`)
  return { dir, zip, app }
}

function installPackageDir(dir) {
  if (!existsSync(join(dir, 'package.json'))) throw new Error(`package: ${dir} has no package.json`)
  log(`package: pushing ${dir}`)
  acdev(['vm', 'push', dir, '/tmp/ytdlp-release'], { timeout: 300_000 })
  const out = guestOut(`
set -e
rm -rf '${GUEST_PKG}'
mkdir -p '$(dirname '${GUEST_PKG}')'
cp -a /tmp/ytdlp-release '${GUEST_PKG}'
chown -R tester:tester '${GUEST_PKG}'
chmod 755 '${GUEST_PKG}'/web/bin/* 2>/dev/null || true
ls -l '${GUEST_PKG}'/web/bin | head -5
`)
  log(out.trim())
}

function installRelease(tag) {
  const { app } = downloadRelease(tag)
  installPackageDir(app)
}

function resetAppData() {
  guest(`rm -rf '${GUEST_DATA}'\n`)
}

function windows(raw = acdev(['webs', '--session', 'vm']).out) {
  const rows = []
  for (const line of raw.split('\n')) {
    const cols = line.trim().split(/\s+/)
    if (cols.length >= 5 && cols[1] === 'app') rows.push({ name: cols[0], app: cols[2], window: cols[3], title: cols.slice(4).join(' ') })
  }
  return rows
}

async function appWindow() {
  for (let i = 0; i < 40; i++) {
    const raw = acdev(['webs', '--session', 'vm']).out
    const w = windows(raw).find((x) => x.app === 'ytdlp' && /^\d{3,}$/.test(x.window))
    if (w) return `w${w.window}`
    if (i % 5 === 0) log(`  webs: ${JSON.stringify(raw.trim().split('\n').slice(1))}`)
    await sleep(500)
  }
  throw new Error('app window did not appear')
}

function parseQuery(out) {
  const items = []
  for (const line of out.split('\n')) {
    const m = /^- (\S+)(?: "([^"]*)")?.*\[(w\d+(?:\.\d+)?)\](?: <([^>]+)>)?/.exec(line.trim())
    if (m) items.push({ role: m[1], name: m[2] ?? '', ref: m[3], tag: m[4] ?? '', hidden: line.includes('[hidden]') })
  }
  return items
}

function query(selector, { win, ref, limit = 200 } = {}) {
  const argv = ['query', selector, '--session', 'vm', '--limit', String(limit)]
  if (win) argv.push('--window', win)
  if (ref) argv.push('--ref', ref)
  const r = acdev(argv, { allowFail: true })
  return r.code === 2 ? [] : parseQuery(r.out)
}

function one(selector, opts = {}) {
  let items = query(selector, opts).filter((x) => !x.hidden)
  if (opts.name) items = items.filter((x) => x.name === opts.name)
  if (!items.length) throw new Error(`no visible ${selector}${opts.name ? ` named ${opts.name}` : ''}`)
  return items[0]
}

function act(ref, action, value) {
  const argv = ['act', ref, action, ...(value === undefined ? [] : [value]), '--session', 'vm']
  return acdev(argv, { allowFail: true })
}

function evaluate(js) {
  const out = acdev(['eval', 'ytdlp', js, '--session', 'vm'], { allowFail: true }).out.trim()
  try {
    return JSON.parse(out)
  } catch {
    return out
  }
}

async function waitFor(fn, { timeout = 60_000, interval = 500, label = 'condition' } = {}) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try {
      last = fn()
      if (last) return last
    } catch (error) {
      last = error.message
    }
    await sleep(interval)
  }
  throw new Error(`timeout waiting for ${label}: ${last}`)
}

function screenshot(name) {
  const file = join(EVIDENCE, name)
  acdev(['screen', '--session', 'vm', '-o', file], { timeout: 60_000 })
  return file
}

function closeApp() {
  const w = windows().find((x) => x.app === 'ytdlp' && /^\d{3,}$/.test(x.window))
  if (!w) return
  act(`w${w.window}`, 'close')
}

async function launchApp({ reset = true } = {}) {
  closeApp()
  await sleep(2000)
  if (reset) resetAppData()
  const out = guestOut(`
set -e
WAYLAND=$(ls /run/user/1001/wayland-* 2>/dev/null | grep -v '\\.' | head -1 | xargs -r basename)
echo "WAYLAND=$WAYLAND"
runuser -u tester -- env XDG_RUNTIME_DIR=/run/user/1001 WAYLAND_DISPLAY="$WAYLAND" acdes open --app ytdlp /home/tester
`)
  if (/not in an acde session/.test(out)) throw new Error(`app launch failed:\n${out}`)
  return appWindow()
}

function downloads() {
  const out = guestOut(`ls -1A '${GUEST_DATA}/downloads' 2>/dev/null || true\n`)
  return out.split('\n').map((line) => line.trim()).filter(Boolean)
}

function historyEntries() {
  const raw = evaluate(
    `[...document.querySelectorAll('#history li')].map(li => li.textContent.trim().replace(/\\s+/g,' '))`,
  )
  return Array.isArray(raw) ? raw : []
}

async function openHistory(index, win) {
  const item = one(`#history li:nth-child(${index}) button`, { win })
  act(item.ref, 'click')
  await waitFor(() => one('dialog button', { win }) && true, { label: 'player dialog', timeout: 90_000 })
}

function mediaState() {
  const raw = evaluate(
    `(() => { const v = document.querySelector('#player-media'); const a = document.querySelector('#player-audio'); const m = (v && !v.hidden && v.currentSrc) ? v : (a && a.currentSrc ? a : (v && v.currentSrc ? v : null)); return m ? { kind: m.tagName.toLowerCase(), src: m.currentSrc, t: m.currentTime, paused: m.paused, err: m.error ? m.error.code : null, ready: m.readyState, status: document.querySelector('#player-status')?.textContent ?? '' } : null })()`,
  )
  return raw
}

async function assertPlayback(win, label) {
  let state = await waitFor(
    () => {
      const s = mediaState()
      return s && typeof s === 'object' && s.src && s.ready >= 2 ? s : null
    },
    { label: `${label} media ready`, timeout: 180_000 },
  )
  if (state.err !== null) throw new Error(`${label}: media error ${state.err}`)
  if (state.paused) {
    const play = query('dialog button', { win }).find((b) => /^Play/.test(b.name))
    if (play) {
      act(play.ref, 'click')
      await sleep(1000)
      state = mediaState()
    }
  }
  if (!state || state.paused) throw new Error(`${label}: media paused (${JSON.stringify(state)})`)
  const before = state.t
  await sleep(1800)
  const after = mediaState()
  if (!after || after.err !== null) throw new Error(`${label}: media failed after start (${JSON.stringify(after)})`)
  if (!(after.t > before + 0.5)) throw new Error(`${label}: time did not advance (${before} -> ${after.t})`)
  return { before, after: after.t, src: after.src, kind: after.kind }
}

async function closeDialog(win) {
  for (let i = 0; i < 3; i++) {
    const btn = query('dialog button', { win }).find((b) => b.name === 'Close')
    if (!btn) return
    act(btn.ref, 'click')
    await sleep(600)
    if (!query('dialog', { win }).some((d) => !d.hidden)) return
  }
}

async function progressSample() {
  const seen = new Set()
  const end = Date.now() + 120_000
  while (Date.now() < end) {
    const state = evaluate(
      `(() => { const p = document.querySelector('#progress'); const t = document.querySelector('#progress-text'); const m = document.querySelector('#message'); return { value: p ? Number(p.value) : null, text: t ? t.textContent.trim() : '', message: m ? m.textContent.trim() : '' } })()`,
    )
    if (state && typeof state === 'object') {
      if (state.value !== null && state.value > 0 && state.value < 100) seen.add(state.value)
      for (const m of state.text.matchAll(/(\d+(?:\.\d+)?)%/g)) seen.add(Number(m[1]))
      if (/^Saved /.test(state.message)) return { done: true, percents: [...seen], text: state.message }
    }
    await sleep(250)
  }
  return { done: false, percents: [...seen], text: '' }
}

function waitSaved(timeout = 180_000) {
  return waitFor(
    () => {
      const text = evaluate(`document.querySelector('#message')?.textContent?.trim() ?? ''`)
      return typeof text === 'string' && /^Saved /.test(text) ? text : null
    },
    { timeout, interval: 400, label: 'Saved status' },
  )
}

function guestFileSize(name) {
  const out = guestOut(`stat -c '%s' '${GUEST_DATA}/downloads/${name}' 2>/dev/null || true\n`)
  const n = Number(out.trim())
  return Number.isFinite(n) && n > 0 ? n : null
}

function pullAndProbe(name) {
  const remote = `${GUEST_DATA}/downloads/${name}`
  const local = join(WORK, 'pulled', name)
  rmSync(local, { force: true })
  mkdirSync(join(WORK, 'pulled'), { recursive: true })
  acdev(['vm', 'pull', remote, local], { timeout: 120_000 })
  const r = run(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,codec_name:format=format_name', '-of', 'json', local], {
    allowFail: true,
  })
  return { local, size: existsSync(local) ? readFileSync(local).length : 0, probe: r.out }
}

function assert(cond, message) {
  if (!cond) throw new Error(message)
}

async function oneRun(runIndex) {
  const results = []
  const record = (name, ok, value, error) => {
    results.push(ok ? { name, ok, value } : { name, ok, error })
    if (ok) log(`  PASS ${name}${value ? ` (${JSON.stringify(value).slice(0, 160)})` : ''}`)
    else log(`  FAIL ${name}: ${error}`)
  }

  log(`run ${runIndex}: reset app data and relaunch`)
  const win = await launchApp()
  log(`run ${runIndex}: window ${win}`)

  // F01: parse the slow HLS master and list its formats.
  log(`run ${runIndex}: F01 formats`)
  try {
    act(one('input', { win, name: 'Media URL' }).ref, 'settext', `${SLOW_MEDIA}/long/master.m3u8`)
    act(one('button', { win, name: 'Inspect' }).ref, 'click')
    await waitFor(() => query('select', { win }).find((x) => x.name === 'Format'), { label: 'format select', timeout: 120_000 })
    const title = evaluate(`document.querySelector('#title')?.textContent?.trim()`)
    const options = query('option', { win }).map((o) => o.name)
    assert(options.length >= 2, `expected 2+ formats, got ${options.length}: ${options.join(', ')}`)
    assert(/360p/.test(options.join(' ')) && /720p/.test(options.join(' ')), `missing 360p/720p in ${options.join(', ')}`)
    assert(title === 'master', `title ${title}`)
    screenshot(`run${runIndex}-f01.png`)
    record('F01 formats', true, { title, options })
  } catch (error) {
    record('F01 formats', false, null, error.message)
  }

  // F02: select 360p, download, and observe real progress.
  let videoName = null
  log(`run ${runIndex}: F02 download`)
  try {
    act(one('select', { win, name: 'Format' }).ref, 'select', '900 · mp4 · 360p')
    act(one('button', { win, name: 'Download video' }).ref, 'click')
    const sample = await progressSample()
    assert(sample.done, 'download did not finish')
    assert(sample.percents.length >= 1, 'no percentage observed during download')
    screenshot(`run${runIndex}-f02.png`)
    const text = sample.text
    const m = /^Saved (.+) \(([^()]+)\)$/.exec(text)
    assert(m, `no Saved line: ${text}`)
    videoName = m[1].split('/').pop()
    const size = guestFileSize(videoName)
    assert(size && size > 100_000, `file size ${size}`)
    const probe = pullAndProbe(videoName)
    const meta = JSON.parse(probe.probe || '{}')
    const v = (meta.streams || []).find((s) => s.codec_type === 'video')
    assert(v && v.width === 640 && v.height === 360, `probe ${probe.probe}`)
    log(`  PASS F02 (percents ${sample.percents.join(',')}; ${videoName} ${size} B; ${v.width}x${v.height})`)
    results.push({ name: 'F02 progress and video', ok: true, value: { percents: sample.percents, file: videoName, size, res: `${v.width}x${v.height}` } })
  } catch (error) {
    log(`  FAIL F02: ${error.message}`)
    results.push({ name: 'F02 progress and video', ok: false, error: error.message })
  }

  // F02b: WebM download for direct playback.
  let webmName = null
  log(`run ${runIndex}: F02b webm download`)
  try {
    act(one('input', { win, name: 'Media URL' }).ref, 'settext', `${MEDIA}/sample.webm`)
    act(one('button', { win, name: 'Inspect' }).ref, 'click')
    await waitFor(() => evaluate(`document.querySelector('#title')?.textContent?.trim()`) === 'sample', { label: 'webm inspect', timeout: 120_000 })
    act(one('button', { win, name: 'Download video' }).ref, 'click')
    const text = await waitSaved()
    const m = /^Saved (.+) \(([^()]+)\)$/.exec(text)
    assert(m, `no Saved line: ${text}`)
    webmName = m[1].split('/').pop()
    assert(webmName.endsWith('.webm'), `unexpected ${webmName}`)
    const size = guestFileSize(webmName)
    assert(size && size > 400_000, `webm size ${size}`)
    log(`  PASS F02b (${webmName} ${size} B)`)
    results.push({ name: 'F02b webm download', ok: true, value: { file: webmName, size } })
  } catch (error) {
    log(`  FAIL F02b: ${error.message}`)
    results.push({ name: 'F02b webm download', ok: false, error: error.message })
  }

  // F03: MP3 from the same WebM.
  let mp3Name = null
  log(`run ${runIndex}: F03 mp3`)
  try {
    act(one('button', { win, name: 'Download MP3' }).ref, 'click')
    const text = await waitSaved()
    const m = /^Saved (.+) \(([^()]+)\)$/.exec(text)
    assert(m, `no Saved line: ${text}`)
    mp3Name = m[1].split('/').pop()
    assert(mp3Name.endsWith('.mp3'), `unexpected ${mp3Name}`)
    const probe = pullAndProbe(mp3Name)
    const meta = JSON.parse(probe.probe || '{}')
    assert(meta.format?.format_name === 'mp3', `probe ${probe.probe}`)
    log(`  PASS F03 (${mp3Name} ${probe.size} B)`)
    results.push({ name: 'F03 mp3', ok: true, value: { file: mp3Name, size: probe.size, format: meta.format.format_name } })
  } catch (error) {
    log(`  FAIL F03: ${error.message}`)
    results.push({ name: 'F03 mp3', ok: false, error: error.message })
  }

  // F04: open each history entry and confirm real playback.
  const entries = historyEntries()
  log(`run ${runIndex}: history ${JSON.stringify(entries)}`)
  const indexOf = (re) => entries.findIndex((e) => re.test(e)) + 1
  const playTests = [
    ['F04 mp4 preview', indexOf(/Video.*master|master.*Video/)],
    ['F04 webm direct', indexOf(/Video.*sample|sample.*Video/)],
    ['F04 mp3 direct', indexOf(/MP3/)],
  ]
  for (const [name, index] of playTests) {
    try {
      await closeDialog(win)
      const entry = entries[index - 1]
      if (!entry) throw new Error(`no history entry ${index}`)
      await openHistory(index, win)
      const state = await assertPlayback(win, name)
      const label = query('dialog button', { win }).map((b) => b.name).join(' ')
      screenshot(`run${runIndex}-${name.replace(/\s+/g, '-').toLowerCase()}.png`)
      await closeDialog(win)
      log(`  PASS ${name} (${state.kind} ${state.before.toFixed(2)}->${state.after.toFixed(2)}s; buttons: ${label})`)
      results.push({ name, ok: true, value: { entry, seconds: [state.before, state.after], buttons: label } })
    } catch (error) {
      log(`  FAIL ${name}: ${error.message}`)
      results.push({ name, ok: false, error: error.message })
      await closeDialog(win).catch(() => {})
    }
  }

  closeApp()
  return results
}

// `acdev vm screenshot` is the only view of the guest screen, so polling it
// while a run drives the app records the real desktop rather than a mock.
function startRecording() {
  if (!RECORD) return null
  const dir = join(WORK, `frames-${Date.now()}`)
  mkdirSync(dir, { recursive: true })
  const stop = join(dir, 'stop')
  const script = [
    'n=0',
    `while [ ! -f '${stop}' ]; do`,
    `  if acdev vm screenshot '${dir}/tmp.png' >/dev/null 2>&1; then`,
    '    n=$((n+1))',
    `    mv '${dir}/tmp.png' '${dir}/'$(printf %05d $n).png`,
    '  fi',
    '  sleep 0.4',
    'done',
  ].join('\n')
  return { dir, stop, child: spawn('bash', ['-c', script], { stdio: 'ignore' }) }
}

function stopRecording(recording) {
  if (!recording) return null
  writeFileSync(recording.stop, '')
  recording.child.kill()
  // Let the in-flight screenshot finish before the frames are read.
  spawnSync('sleep', ['1'])
  const out = join(EVIDENCE, 'guest-run.mp4')
  const encoded = spawnSync(
    'ffmpeg',
    ['-y', '-framerate', '1.5', '-i', join(recording.dir, '%05d.png'), '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-crf', '26', '-movflags', '+faststart', out],
    { encoding: 'utf8' },
  )
  if (encoded.status !== 0) throw new Error(`ffmpeg: ${(encoded.stderr || '').slice(-400)}`)
  rmSync(recording.dir, { recursive: true, force: true })
  return out
}

async function n01Run() {
  const results = []
  const record = (name, ok, value, error) => {
    results.push(ok ? { name, ok, value } : { name, ok, error })
    if (ok) log(`  PASS ${name}${value ? ` (${JSON.stringify(value).slice(0, 160)})` : ''}`)
    else log(`  FAIL ${name}: ${error}`)
  }

  log('n01: reset app data and launch')
  let win = await launchApp()
  let interrupted = null
  try {
    act(one('input', { win, name: 'Media URL' }).ref, 'settext', `${SLOW_MEDIA}/long/master.m3u8`)
    act(one('button', { win, name: 'Inspect' }).ref, 'click')
    await waitFor(() => query('select', { win }).find((x) => x.name === 'Format'), {
      label: 'format select',
      timeout: 120_000,
    })
    act(one('select', { win, name: 'Format' }).ref, 'select', '900 · mp4 · 360p')
    act(one('button', { win, name: 'Download video' }).ref, 'click')
    const started = await waitFor(
      () => {
        const state = evaluate(
          `(() => { const p = document.querySelector('#progress'); const m = document.querySelector('#message'); return { value: p ? Number(p.value) : null, message: m ? m.textContent.trim() : '' } })()`,
        )
        return state && typeof state === 'object' && state.value >= 3 && state.value < 90 ? state : null
      },
      { label: 'download progress above 3%', timeout: 120_000, interval: 250 },
    )
    screenshot('n01-downloading.png')
    log(`n01: download at ${started.value}%, closing the app`)

    closeApp()
    await waitFor(
      () => !windows().some((x) => x.app === 'ytdlp' && /^\d{3,}$/.test(x.window)),
      { label: 'app window closed', timeout: 30_000 },
    )
    // The backend marks the running task interrupted on SIGTERM.
    await sleep(3000)
    win = await launchApp({ reset: false })

    const row = await waitFor(() => query('li', { win }).find((x) => /Interrupted/.test(x.name)), {
      label: 'interrupted task row',
      timeout: 60_000,
    })
    assert(/^master, /.test(row.name), `unexpected task row ${row.name}`)
    const resume = one('button', { win, name: 'Resume master' })
    screenshot('n01-interrupted.png')
    record('N01 interrupted task survives restart', true, { row: row.name, percent: started.value })
    interrupted = resume
  } catch (error) {
    record('N01 interrupted task survives restart', false, null, error.message)
  }

  try {
    assert(interrupted, 'no interrupted task to resume')
    const before = historyEntries().length
    assert(before === 0, `history before resume: ${before}`)
    act(interrupted.ref, 'click')
    const text = await waitSaved(300_000)
    const entries = historyEntries()
    assert(entries.length === 1, `history after resume: ${entries.length}`)
    const files = downloads()
    assert(files.length === 1, `downloads after resume: ${files.join(', ') || '(empty)'}`)
    assert(!files[0].endsWith('.part'), `leftover part file ${files[0]}`)
    const size = guestFileSize(files[0])
    assert(size && size > 100_000, `file size ${size}`)
    const probe = pullAndProbe(files[0])
    const meta = JSON.parse(probe.probe || '{}')
    const v = (meta.streams || []).find((s) => s.codec_type === 'video')
    assert(v && v.width === 640 && v.height === 360, `probe ${probe.probe}`)
    assert(!query('button', { win }).some((b) => /^Resume /.test(b.name)), 'Resume still shown after completion')
    screenshot('n01-resumed.png')
    record('N01 resume completes once', true, { saved: text, file: files[0], size, history: entries.length })
  } catch (error) {
    record('N01 resume completes once', false, null, error.message)
  }

  closeApp()
  return results
}

async function main() {
  mkdirSync(WORK, { recursive: true })
  mkdirSync(EVIDENCE, { recursive: true })
  log(`install=${INSTALL} runs=${RUNS} media=${MEDIA} slow=${SLOW_MEDIA} evidence=${EVIDENCE}`)

  await ensureVm()
  await ensureLogin()

  if (PACKAGE) {
    installPackageDir(resolve(PACKAGE))
    await restartSession()
  } else if (!SKIP_INSTALL) {
    installRelease(TAG)
    await restartSession()
  } else {
    log('install: skipped')
  }

  const recording = startRecording()
  const all = []
  if (ONLY === 'n01') {
    log('\n=== N01 recovery ===')
    all.push({ run: 1, scenario: 'n01', results: await n01Run() })
  } else {
    for (let i = 1; i <= RUNS; i++) {
      log(`\n=== run ${i}/${RUNS} ===`)
      const results = await oneRun(i)
      all.push({ run: i, results })
    }
  }

  if (!KEEP_VM) closeApp()
  const video = stopRecording(recording)
  if (video) log(`recording: ${video}`)
  const failed = all.flatMap((r) => r.results.filter((x) => !x.ok).map((x) => ({ run: r.run, ...x })))
  const summary = {
    install: INSTALL,
    at: new Date().toISOString(),
    runs: RUNS,
    only: ONLY,
    recording: video,
    passed: all.flatMap((r) => r.results).filter((x) => x.ok).length,
    failed: failed.length,
    failures: failed,
  }
  writeFileSync(join(EVIDENCE, 'summary.json'), JSON.stringify({ summary, all }, null, 2))
  log(`\nsummary: ${summary.passed} passed, ${summary.failed} failed -> ${join(EVIDENCE, 'summary.json')}`)
  if (failed.length) {
    for (const f of failed) log(`  run ${f.run} ${f.name}: ${f.error}`)
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})
