import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Word } from './describe.ts'

const run = promisify(execFile)

const MODEL = process.env.WHISPER_MODEL ?? path.join(os.homedir(), '.cache/whisper-cpp/ggml-large-v3-turbo.bin')
const LANG = process.env.WHISPER_LANG ?? 'auto'
const THREADS = String(Math.min(os.cpus().length, 12))
const WHISPER = process.env.WHISPER_BIN ?? 'whisper-cli'

/** Transcribe an audio file into words with start/end times in ms. */
export async function transcribe(audioFile: string): Promise<Word[]> {
  const base = audioFile.replace(/\.[^.]+$/, '')
  const wav = `${base}.wav`
  await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', audioFile, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav])
  // -ml 1 -sow: one segment per word, so each word gets its own timestamps.
  await run(WHISPER, ['-m', MODEL, '-l', LANG, '-t', THREADS, '-ml', '1', '-sow', '-oj', '-np', '-of', base, '-f', wav], {
    maxBuffer: 64 * 1024 * 1024,
  })
  const json = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8')) as {
    transcription: { offsets: { from: number; to: number }; text: string }[]
  }
  return json.transcription
    .filter((s) => s.text.trim() && !/^\s*\[.*\]\s*$/.test(s.text)) // drop "[BLANK_AUDIO]" etc.
    .map((s) => ({ start: s.offsets.from, end: s.offsets.to, text: s.text }))
}

export function transcriberInfo() {
  return { model: MODEL, lang: LANG, modelExists: fs.existsSync(MODEL) }
}
