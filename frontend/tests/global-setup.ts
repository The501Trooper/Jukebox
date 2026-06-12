import { execSync } from 'child_process'
import { existsSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const BACKEND_URL = 'http://localhost:8000'
const FIXTURES_DIR = path.resolve(__dirname, 'fixtures/media')
const BACKEND_DIR = path.resolve(__dirname, '../../backend')

const FIXTURE_FILES: Record<string, string> = {
  'track1.mp3': 'ffmpeg -y -f lavfi -i "sine=frequency=440:duration=2" '
    + '-metadata title="E2E Track One" -metadata artist="E2E Test Artist" '
    + '-metadata album="E2E Test Album" -metadata track=1 -metadata date=2021 -q:a 9 "{out}"',
  'track2.mp3': 'ffmpeg -y -f lavfi -i "sine=frequency=523:duration=2" '
    + '-metadata title="E2E Track Two" -metadata artist="E2E Test Artist" '
    + '-metadata album="E2E Test Album" -metadata track=2 -metadata date=2021 -q:a 9 "{out}"',
  'video1.mp4': 'ffmpeg -y -f lavfi -i "color=c=blue:s=320x240:d=2" '
    + '-f lavfi -i "anullsrc=r=44100:cl=mono" -c:v libx264 -c:a aac -pix_fmt yuv420p '
    + '-shortest -metadata title="E2E Video One" "{out}"',
}

async function checkBackend(): Promise<void> {
  try {
    const res = await fetch(`${BACKEND_URL}/api/health`)
    if (!res.ok) throw new Error(`status ${res.status}`)
  } catch (err) {
    throw new Error(
      `Playwright global setup: backend not reachable at ${BACKEND_URL}/api/health. `
      + `Start it with "cd backend && uvicorn app.main:app --port 8000" before running the test suite. (${err})`
    )
  }
}

function ensureFixtures(): void {
  for (const [filename, cmdTemplate] of Object.entries(FIXTURE_FILES)) {
    const outPath = path.join(FIXTURES_DIR, filename)
    if (existsSync(outPath)) continue
    const cmd = cmdTemplate.replace('{out}', outPath)
    execSync(cmd, { stdio: 'inherit' })
  }
}

function seedDatabase(): void {
  execSync(`python -m scripts.seed_e2e_data "${FIXTURES_DIR}"`, {
    cwd: BACKEND_DIR,
    stdio: 'inherit',
  })
}

export default async function globalSetup(): Promise<void> {
  await checkBackend()
  ensureFixtures()
  seedDatabase()
}
