#!/usr/bin/env bun
// Desktop E2E for the Dopame guest, driven by acdev's semantic tools.
//
// `acdev test --vm` stops at its automated login (see issue #1), so this
// adapter logs in with `acdev vm login` and falls back to VNC on images whose
// greeter hangs there. It installs a package in the guest and drives the app
// with acdev inspect/query/act/eval. Actions are called through acdev action,
// which reaches the app through the real session manager. Every check uses
// real downloads and real media; nothing is mocked.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = process.env.VM_E2E_REPO || '0x00-Migration/app-yt-dlp-lora-sys'
const MEDIA = process.env.VM_E2E_MEDIA || 'http://10.0.2.2:8099'
const SLOW_MEDIA = process.env.VM_E2E_SLOW_MEDIA || 'http://10.0.2.2:8100'
// Big Buck Bunny, (c) Blender Foundation, CC-BY 3.0: an online file we may
// download. The guest reaches it through the QEMU user network.
const ONLINE =
  process.env.VM_E2E_ONLINE ||
  'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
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

async function officialLogin() {
  log('login: acdev vm login tester')
  const r = acdev(['vm', 'login', 'tester'], { allowFail: true, timeout: 240_000 })
  if (r.code !== 0) log(`login: acdev vm login exited ${r.code}: ${r.out.trim().slice(-300)}`)
  return Boolean(testerSession())
}

async function ensureLogin() {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (testerSession()) {
      log('login: tester session present')
      acdev(['inspect', '--session', 'vm'], { timeout: 60_000 })
      return
    }
    // The first login after a restart is known to be turned down; the next
    // attempt goes in. Only images whose greeter hangs need the VNC path.
    if (await officialLogin()) continue
    await vncLogin()
  }
  throw new Error('login: no tester session after 4 attempts')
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
  // vm push merges into an existing remote directory, so a stale tree from an
  // earlier package would survive the copy and make the install differ from
  // the artifact under test.
  guest('rm -rf /tmp/ytdlp-release\n')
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

// The action output is one JSON object on stdout; progress goes to stderr.
// The agent prints the result as pretty-printed JSON, so find the first
// balanced object in the output instead of expecting one line.
function parseAction(text) {
  const source = String(text || '')
  for (let start = source.indexOf('{'); start !== -1; start = source.indexOf('{', start + 1)) {
    let depth = 0
    let quoted = false
    let escaped = false
    for (let i = start; i < source.length; i++) {
      const ch = source[i]
      if (quoted) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') quoted = false
      } else if (ch === '"') quoted = true
      else if (ch === '{') depth++
      else if (ch === '}' && --depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1))
        } catch {
          break
        }
      }
    }
  }
  return null
}

function percents(text) {
  return [...String(text || '').matchAll(/(\d+(?:\.\d+)?)%/g)].map((m) => Number(m[1]))
}

// acdev action is the official agent path: the call goes through the session
// manager, and the system agent decides whether to run it.
function actionCall(name, input, { timeout = 300_000 } = {}) {
  const r = spawnSync('acdev', ['action', 'ytdlp', name, JSON.stringify(input), '--session', 'vm'], {
    encoding: 'utf8',
    timeout,
    env,
  })
  return {
    code: r.status,
    result: parseAction(r.stdout),
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    percents: percents(r.stderr),
  }
}

function actionOk(name, input, opts) {
  const r = actionCall(name, input, opts)
  if (r.code !== 0 || !r.result?.ok) {
    const detail = r.result?.error ? `${r.result.error.code}: ${r.result.error.message}` : (r.stdout + r.stderr).trim()
    throw new Error(`${name} failed (exit ${r.code}): ${detail.slice(-500)}`)
  }
  return r
}

// Cancel like a person does: Ctrl-C after the download has reported progress.
function actionCancel(name, input, { minPercent = 5, timeout = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('acdev', ['action', 'ytdlp', name, JSON.stringify(input), '--session', 'vm'], { env })
    let stdout = ''
    let stderr = ''
    let sent = false
    const send = () => {
      if (sent) return
      sent = true
      child.kill('SIGINT')
    }
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
      if (!sent && percents(stderr).some((p) => p >= minPercent)) send()
    })
    const timer = setTimeout(send, timeout)
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, result: parseAction(stdout), stdout, stderr, percents: percents(stderr), sent })
    })
  })
}

function guestJson(path) {
  const out = guestOut(`cat '${path}' 2>/dev/null || true\n`).trim()
  try {
    return JSON.parse(out)
  } catch {
    return null
  }
}

function guestSha(name) {
  const out = guestOut(`sha256sum '${GUEST_DATA}/downloads/${name}' 2>/dev/null || true\n`).trim()
  const match = /^([0-9a-f]{64})\s/.exec(out)
  return match ? match[1] : null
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
  // A row has three buttons; the first is Edit tags. Pick Open by its
  // accessible name so the player dialog opens, not the tags dialog.
  const buttons = query(`#history li:nth-child(${index}) button`, { win })
  const open = buttons.find((b) => !b.hidden && /^Open\b/.test(b.name))
  if (!open) throw new Error(`no Open button in history row ${index}: ${buttons.map((b) => b.name).join(', ')}`)
  act(open.ref, 'click')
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

function collector() {
  const results = []
  const record = (name, ok, value, error, status) => {
    results.push(ok ? { name, ok, value } : { name, ok, status: status || 'fail', error })
    if (ok) log(`  PASS ${name}${value ? ` (${JSON.stringify(value).slice(0, 160)})` : ''}`)
    else log(`  ${status === 'blocked' ? 'BLOCKED' : 'FAIL'} ${name}: ${error}`)
  }
  return { results, record }
}

async function n01Run(runIndex = 1) {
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
    screenshot(`run${runIndex}-n01-downloading.png`)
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
    screenshot(`run${runIndex}-n01-interrupted.png`)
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
    screenshot(`run${runIndex}-n01-resumed.png`)
    record('N01 resume completes once', true, { saved: text, file: files[0], size, history: entries.length })
  } catch (error) {
    record('N01 resume completes once', false, null, error.message)
  }

  closeApp()
  return results
}

// The four Actions run through the session manager, as the system agent calls
// them. Each assertion reads the real job record, the real file, or the real
// history, so a passing call cannot come from a mock.
async function actionsRun(runIndex) {
  const { results, record } = collector()
  const tag = (name) => `run${runIndex}-${name}`
  log(`run ${runIndex}: actions: reset app data and launch`)
  let win
  try {
    win = await launchApp()
  } catch (error) {
    record('Actions app launch', false, null, error.message)
    return results
  }

  let video = null
  let audio = null

  try {
    const r = actionOk('inspect_media', { url: `${SLOW_MEDIA}/long/master.m3u8` })
    const out = r.result.output || {}
    const formats = Array.isArray(out.formats) ? out.formats : []
    assert(out.title === 'master', `title ${out.title}`)
    assert(formats.some((f) => /360p/.test(f.label || '')), `no 360p format in ${formats.map((f) => f.label).join(', ')}`)
    assert(r.result.untrusted === true, 'result is not marked untrusted')
    screenshot(tag('actions-inspect.png'))
    record('Actions inspect_media', true, {
      title: out.title,
      formats: formats.length,
      untrusted: r.result.untrusted,
    })
  } catch (error) {
    record('Actions inspect_media', false, null, error.message)
  }

  try {
    const r = actionOk('download_media', {
      url: `${SLOW_MEDIA}/long/master.m3u8`,
      formatId: '900',
      title: 'action video',
    })
    const out = r.result.output
    assert(out.mode === 'video', `mode ${out.mode}`)
    const name = out.file.split('/').pop()
    assert(name.endsWith('.mp4'), `file ${name}`)
    const sha = guestSha(name)
    assert(sha && sha === out.sha256, `sha ${sha} != ${out.sha256}`)
    assert(guestFileSize(name) === out.size, `size ${guestFileSize(name)} != ${out.size}`)
    const mid = r.percents.filter((p) => p > 0 && p < 100)
    assert(mid.length >= 1, `no intermediate progress: ${r.percents.join(',')}`)
    video = { id: out.jobId, name, sha256: out.sha256 }
    screenshot(tag('actions-video.png'))
    record('Actions download_media progress and file', true, {
      file: name,
      size: out.size,
      sha256: out.sha256,
      percents: r.percents,
    })
  } catch (error) {
    record('Actions download_media progress and file', false, null, error.message)
  }

  try {
    const r = actionOk('download_audio', { url: `${MEDIA}/sample.webm`, title: 'action audio' })
    const out = r.result.output
    assert(out.mode === 'audio', `mode ${out.mode}`)
    const name = out.file.split('/').pop()
    assert(name.endsWith('.mp3'), `file ${name}`)
    const sha = guestSha(name)
    assert(sha && sha === out.sha256, `sha ${sha} != ${out.sha256}`)
    audio = { id: out.jobId, name }
    record('Actions download_audio mp3', true, { file: name, size: out.size, sha256: out.sha256 })
  } catch (error) {
    record('Actions download_audio mp3', false, null, error.message)
  }

  try {
    assert(video, 'no video download to open')
    const r = actionOk('open_download', { id: video.id })
    const out = r.result.output
    assert(out.kind === 'video', `kind ${out.kind}`)
    assert(out.url === `/api/play/${encodeURIComponent(video.id)}`, `url ${out.url}`)
    assert(out.file.endsWith(video.name), `file ${out.file}`)
    assert(out.sha256 === video.sha256, `sha ${out.sha256}`)
    record('Actions open_download', true, { kind: out.kind, url: out.url, preview: out.preview, sha256: out.sha256 })
  } catch (error) {
    record('Actions open_download', false, null, error.message)
  }

  const expectError = (label, call, code) => {
    try {
      const r = call()
      assert(r.code !== 0 && r.result && r.result.ok !== true, `${label}: call succeeded (exit ${r.code})`)
      const got = r.result?.error?.code
      assert(got === code, `${label}: error ${got} (${JSON.stringify(r.result)})`)
      record(label, true, { code: got })
    } catch (error) {
      record(label, false, null, error.message)
    }
  }
  expectError('Actions reject a missing url', () => actionCall('inspect_media', {}), 'bad_args')
  expectError(
    'Actions reject an unknown argument',
    () => actionCall('inspect_media', { url: `${MEDIA}/sample.webm`, extra: true }),
    'bad_args',
  )
  expectError('Actions reject a non-http url', () => actionCall('download_media', { url: 'file:///etc/passwd' }), 'bad_args')
  expectError('Actions report an unknown download id', () => actionCall('open_download', { id: 'missing-id' }), 'failed')

  try {
    const r = await actionCancel('download_media', {
      url: `${SLOW_MEDIA}/long/master.m3u8`,
      formatId: '3000',
      title: 'cancel probe',
    })
    assert(r.sent, 'no cancel signal was sent')
    assert(r.result && r.result.ok !== true, `cancel call succeeded (exit ${r.code})`)
    assert(r.result?.error?.code === 'cancelled', `error ${JSON.stringify(r.result)}`)
    const mid = r.percents.filter((p) => p > 0 && p < 100)
    assert(mid.length >= 1, `no progress before the cancel: ${r.percents.join(',')}`)
    await sleep(2500)
    const jobs = guestJson(`${GUEST_DATA}/jobs.json`) || []
    const job = jobs.find((j) => j.title === 'cancel probe')
    assert(job && job.status === 'cancelled', `job ${JSON.stringify(job)}`)
    const finalName = 'master [master] [3000].mp4'
    const parts = downloads().filter((f) => f.startsWith(finalName))
    assert(parts.some((f) => f.endsWith('.part')), `no partial file after the cancel: ${parts.join(', ')}`)
    assert(!parts.includes(finalName), `completed file after the cancel: ${parts.join(', ')}`)
    const procs = guestOut(`pgrep -af 'yt-dlp' || true\npgrep -af 'ffmpeg' || true\n`).trim()
    assert(!procs, `leftover process: ${procs}`)
    screenshot(tag('actions-cancelled.png'))
    record('Actions cancel stops the download', true, {
      percents: r.percents,
      job: job.status,
      partial: parts,
    })
  } catch (error) {
    record('Actions cancel stops the download', false, null, error.message)
  }

  try {
    closeApp()
    await sleep(2000)
    win = await launchApp({ reset: false })
    const entries = await waitFor(
      () => {
        const list = historyEntries()
        return list.length >= 2 ? list : null
      },
      { label: 'history after restart', timeout: 60_000 },
    )
    assert(entries.length === 2, `history ${entries.length}`)
    assert(entries.some((e) => /action video/.test(e)), `no action video in ${JSON.stringify(entries)}`)
    assert(entries.some((e) => /action audio/.test(e)), `no action audio in ${JSON.stringify(entries)}`)
    assert(!entries.some((e) => /cancel probe/.test(e)), 'the cancelled download is in history')
    screenshot(tag('actions-history.png'))
    record('Actions downloads persist across a restart', true, { entries })
  } catch (error) {
    record('Actions downloads persist across a restart', false, null, error.message)
  }

  closeApp()
  return results
}

// N02, N03 and N04 through the real UI: tags typed into the dialog, the verify
// button against real bytes, and the CSV written through the system save dialog.
async function extrasRun(runIndex) {
  const { results, record } = collector()
  const tag = (name) => `run${runIndex}-${name}`
  log(`run ${runIndex}: extras: reset app data and launch`)
  let win
  try {
    win = await launchApp()
  } catch (error) {
    record('Extras app launch', false, null, error.message)
    return results
  }

  let videoName = null
  let mp3Name = null
  try {
    act(one('input', { win, name: 'Media URL' }).ref, 'settext', `${MEDIA}/sample.webm`)
    act(one('button', { win, name: 'Inspect' }).ref, 'click')
    await waitFor(() => evaluate(`document.querySelector('#title')?.textContent?.trim()`) === 'sample', {
      label: 'webm inspect',
      timeout: 120_000,
    })
    act(one('button', { win, name: 'Download video' }).ref, 'click')
    let saved = /^Saved (.+) \(([^()]+)\)$/.exec(await waitSaved())
    assert(saved, 'no Saved line for the video')
    videoName = saved[1].split('/').pop()
    act(one('button', { win, name: 'Download MP3' }).ref, 'click')
    saved = /^Saved (.+) \(([^()]+)\)$/.exec(await waitSaved())
    assert(saved, 'no Saved line for the MP3')
    mp3Name = saved[1].split('/').pop()
    await waitFor(() => historyEntries().length === 2, { label: 'two history rows' })
    record('Extras prepare two downloads', true, { videoName, mp3Name })
  } catch (error) {
    record('Extras prepare two downloads', false, null, error.message)
  }

  const chips = (row) =>
    evaluate(`[...document.querySelectorAll('#history li:nth-child(${row}) .history-tag')].map((x) => x.textContent)`)
  const editTags = async (row, value) => {
    act(one(`#history li:nth-child(${row}) button`, { win, name: 'Edit tags for sample' }).ref, 'click')
    await waitFor(() => query('input', { win }).find((x) => x.name === 'Tags'), { label: 'tags dialog' })
    act(one('input', { win, name: 'Tags' }).ref, 'settext', value)
    act(one('button', { win, name: 'Save tags' }).ref, 'click')
  }

  try {
    assert(videoName && mp3Name, 'downloads missing')
    await editTags(2, ' 工作 , my tag , 测试 ')
    await waitFor(() => (chips(2) || []).length === 3, { label: 'video tag chips' })
    await editTags(1, '=1+1')
    await waitFor(() => (chips(1) || []).length === 1, { label: 'mp3 tag chip' })
    const hist = guestJson(`${GUEST_DATA}/history.json`) || []
    const videoEntry = hist.find((e) => e.file.endsWith('.webm'))
    const mp3Entry = hist.find((e) => e.file.endsWith('.mp3'))
    assert(videoEntry && videoEntry.tags.join('|') === '工作|my tag|测试', `video tags ${JSON.stringify(videoEntry?.tags)}`)
    assert(mp3Entry && mp3Entry.tags.join('|') === '=1+1', `mp3 tags ${JSON.stringify(mp3Entry?.tags)}`)
    const options = query('option', { win }).map((o) => o.name)
    assert(['工作', 'my tag', '测试', '=1+1'].every((t) => options.includes(t)), `filter options ${options.join(', ')}`)
    screenshot(tag('n02-tags.png'))
    record('N02 tags saved and trimmed', true, { videoTags: videoEntry.tags, mp3Tags: mp3Entry.tags })
  } catch (error) {
    record('N02 tags saved and trimmed', false, null, error.message)
  }

  try {
    const filter = () => one('select', { win, name: 'Filter by tag' })
    act(filter().ref, 'select', '工作')
    await waitFor(
      () => {
        const list = historyEntries()
        return list.length === 1 && /Video/.test(list[0])
      },
      { label: 'filter by 工作' },
    )
    act(filter().ref, 'select', '=1+1')
    await waitFor(
      () => {
        const list = historyEntries()
        return list.length === 1 && /MP3/.test(list[0])
      },
      { label: 'filter by =1+1' },
    )
    screenshot(tag('n02-filter.png'))
    act(filter().ref, 'select', '')
    await waitFor(() => historyEntries().length === 2, { label: 'filter cleared' })
    record('N02 filter by tag', true, { rows: historyEntries() })
  } catch (error) {
    record('N02 filter by tag', false, null, error.message)
  }

  try {
    assert(videoName, 'no video download')
    const row = 2
    const status = () =>
      evaluate(`document.querySelector('#history li:nth-child(${row}) .history-verify')?.textContent?.trim() ?? ''`)
    const verify = () =>
      act(one(`#history li:nth-child(${row}) button`, { win, name: 'Verify sample' }).ref, 'click')
    verify()
    const matched = await waitFor(
      () => {
        const text = status()
        return /^Matched /.test(text) ? text : null
      },
      { label: 'verify matched' },
    )
    guestOut(
      `cp '${GUEST_DATA}/downloads/${videoName}' '${GUEST_DATA}/downloads/${videoName}.bak'\n` +
        `printf x >> '${GUEST_DATA}/downloads/${videoName}'\n`,
    )
    verify()
    const changed = await waitFor(
      () => {
        const text = status()
        return /^Changed: recorded/.test(text) ? text : null
      },
      { label: 'verify changed' },
    )
    screenshot(tag('n03-changed.png'))
    guestOut(`mv '${GUEST_DATA}/downloads/${videoName}' '${GUEST_DATA}/downloads/${videoName}.hidden'\n`)
    verify()
    const missing = await waitFor(
      () => {
        const text = status()
        return text === 'File missing' ? text : null
      },
      { label: 'verify missing' },
    )
    screenshot(tag('n03-missing.png'))
    guestOut(
      `mv '${GUEST_DATA}/downloads/${videoName}.bak' '${GUEST_DATA}/downloads/${videoName}'\n` +
        `rm -f '${GUEST_DATA}/downloads/${videoName}.hidden'\n`,
    )
    verify()
    const restored = await waitFor(
      () => {
        const text = status()
        return /^Matched /.test(text) ? text : null
      },
      { label: 'verify restored' },
    )
    const hist = guestJson(`${GUEST_DATA}/history.json`) || []
    const entry = hist.find((e) => e.file.endsWith('.webm'))
    assert(entry && entry.sha256, 'the recorded sha256 is missing')
    record('N03 integrity detects change and loss', true, {
      matched,
      changed,
      missing,
      restored,
      sha256: entry.sha256,
    })
  } catch (error) {
    record('N03 integrity detects change and loss', false, null, error.message)
  }

  try {
    assert(videoName && mp3Name, 'downloads missing')
    guestOut(`rm -f /home/tester/ytdlp-history.csv\n`)
    act(one('button', { win, name: 'Export CSV' }).ref, 'click')
    await sleep(4000)
    let found = null
    for (let attempt = 0; attempt < 6 && !found; attempt++) {
      vnc('key', 'enter')
      await sleep(3000)
      found = guestOut(`ls -1 /home/tester/ytdlp-history*.csv 2>/dev/null | head -1\n`).trim() || null
    }
    assert(found, 'no CSV file after the save dialog')
    const local = join(WORK, `export-run${runIndex}.csv`)
    rmSync(local, { force: true })
    acdev(['vm', 'pull', found, local], { timeout: 120_000 })
    const bytes = readFileSync(local)
    assert(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf, 'the CSV has no UTF-8 BOM')
    const text = bytes.toString('utf8').slice(1)
    assert(
      text.startsWith('id,title,mode,file,size,sha256,tags,createdAt,finishedAt\r\n'),
      `header ${JSON.stringify(text.slice(0, 80))}`,
    )
    assert(!/(^|[^\r])\n/.test(text), 'a line ends without CRLF')
    const rows = text.trimEnd().split('\r\n').slice(1)
    assert(rows.length === 2, `rows ${rows.length}`)
    const hist = guestJson(`${GUEST_DATA}/history.json`) || []
    for (const entry of hist) assert(rows.some((r) => r.includes(entry.sha256)), `missing sha ${entry.sha256}`)
    assert(rows.some((r) => r.includes('工作;my tag;测试')), 'the video tags are missing')
    assert(rows.some((r) => r.includes("'=1+1")), 'the formula tag is not neutralised')
    screenshot(tag('n04-export.png'))
    record('N04 CSV saved and verified', true, { file: found, rows: rows.length, bom: true, crlf: true })
  } catch (error) {
    record('N04 CSV saved and verified', false, null, error.message)
  }

  try {
    closeApp()
    await sleep(2000)
    win = await launchApp({ reset: false })
    await waitFor(() => historyEntries().length === 2, { label: 'history after restart' })
    const tags = evaluate(`[...document.querySelectorAll('#history .history-tag')].map((x) => x.textContent)`)
    assert(
      Array.isArray(tags) && ['工作', 'my tag', '测试', '=1+1'].every((t) => tags.includes(t)),
      `tag chips ${JSON.stringify(tags)}`,
    )
    const options = query('option', { win }).map((o) => o.name)
    assert(options.includes('工作') && options.includes('=1+1'), `filter options ${options.join(', ')}`)
    const csv = guestOut(`test -f /home/tester/ytdlp-history.csv && echo yes || echo no\n`).trim()
    assert(csv === 'yes', 'the exported CSV is gone after the restart')
    screenshot(tag('extras-restart.png'))
    record('N02/N04 data survives a restart', true, { tags, options })
  } catch (error) {
    record('N02/N04 data survives a restart', false, null, error.message)
  }

  closeApp()
  return results
}

// One real online file with a licence that allows download (Big Buck Bunny,
// CC-BY 3.0). If the guest cannot reach it, the check is BLOCKED, not passed.
async function onlineRun(runIndex) {
  const { results, record } = collector()
  log(`run ${runIndex}: online: reset app data and launch`)
  try {
    await launchApp()
  } catch (error) {
    record('Online app launch', false, null, error.message)
    return results
  }
  try {
    const head = guestOut(`curl -sI -m 20 '${ONLINE}' | head -1\n`).trim()
    if (!/^HTTP\/[12](\.[01])? 200/.test(head)) {
      record('Online licensed media', false, null, `no 200 from ${ONLINE}: ${head || '(no response)'}`, 'blocked')
      closeApp()
      return results
    }
    const inspected = actionOk('inspect_media', { url: ONLINE })
    const info = inspected.result.output || {}
    assert(/big.?buck.?bunny/i.test(String(info.title || '')), `title ${info.title}`)
    const r = actionOk('download_media', { url: ONLINE, title: 'online sample' }, { timeout: 300_000 })
    const out = r.result.output
    const name = out.file.split('/').pop()
    assert(name.endsWith('.mp4'), `file ${name}`)
    assert(out.size > 100_000, `size ${out.size}`)
    assert(guestSha(name) === out.sha256, 'sha mismatch')
    screenshot(`run${runIndex}-online.png`)
    record('Online licensed media', true, {
      title: info.title,
      file: name,
      size: out.size,
      sha256: out.sha256,
      url: ONLINE,
    })
  } catch (error) {
    record('Online licensed media', false, null, error.message)
  }
  closeApp()
  return results
}

const SCENARIOS = [
  ['core', oneRun],
  ['actions', actionsRun],
  ['n01', n01Run],
  ['extras', extrasRun],
  ['online', onlineRun],
]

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

  const wanted = ONLY ? ONLY.split(',').map((name) => name.trim()) : null
  const selected = wanted ? SCENARIOS.filter(([name]) => wanted.includes(name)) : SCENARIOS
  if (!selected.length) throw new Error(`unknown --only ${ONLY}; choose ${SCENARIOS.map(([name]) => name).join(', ')}`)

  const recording = startRecording()
  const all = []
  for (let run = 1; run <= RUNS; run++) {
    log(`\n=== run ${run}/${RUNS} ===`)
    for (const [scenario, scenarioRun] of selected) {
      log(`\n--- ${scenario} (run ${run}) ---`)
      all.push({ run, scenario, results: await scenarioRun(run) })
    }
    writeFileSync(
      join(EVIDENCE, `summary-run${run}.json`),
      JSON.stringify({ run, at: new Date().toISOString(), scenarios: all.filter((item) => item.run === run) }, null, 2),
    )
  }

  if (!KEEP_VM) closeApp()
  const video = stopRecording(recording)
  if (video) log(`recording: ${video}`)
  const items = all.flatMap((entry) => entry.results.map((item) => ({ run: entry.run, scenario: entry.scenario, ...item })))
  const failed = items.filter((item) => !item.ok && item.status !== 'blocked')
  const blocked = items.filter((item) => !item.ok && item.status === 'blocked')
  const summary = {
    install: INSTALL,
    at: new Date().toISOString(),
    runs: RUNS,
    scenarios: selected.map(([name]) => name),
    recording: video,
    passed: items.filter((item) => item.ok).length,
    failed: failed.length,
    blocked: blocked.length,
    failures: failed,
    blockedChecks: blocked,
  }
  writeFileSync(join(EVIDENCE, 'summary.json'), JSON.stringify({ summary, all }, null, 2))
  log(
    `\nsummary: ${summary.passed} passed, ${summary.failed} failed, ${summary.blocked} blocked -> ${join(EVIDENCE, 'summary.json')}`,
  )
  if (failed.length) {
    for (const f of failed) log(`  run ${f.run} ${f.scenario} ${f.name}: ${f.error}`)
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})
