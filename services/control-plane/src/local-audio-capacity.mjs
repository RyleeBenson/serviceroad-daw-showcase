import { mkdirSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** One native audio process per Linux container allocation. The kernel lock
 * belongs to the actual process, not a JS promise or stale PID file. --no-fork
 * replaces flock with the tool, preserving existing timeout/cancellation PIDs
 * and unmodified stdin/stdout. Never use --close, unlink the directory, or take
 * a second enclosing lock: a native tool may need this same admission path.
 * Queuing consumes the caller's existing timeout; it never extends a job lease.
 * This is execution capacity only, not source or musical qualification. */
export function localAudioCommand(binary, args, { timeoutMs = 120000 } = {}) {
  if (typeof binary !== 'string' || !binary || binary.includes('\0') || !Array.isArray(args)
      || args.some(arg => typeof arg !== 'string' || arg.includes('\0')))
    throw new TypeError('Local audio execution requires a trusted executable and string arguments.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2700000)
    throw new TypeError('Local audio execution deadline must be bounded to at most forty-five minutes.');
  // Preserve the existing non-Linux local tools without asserting that they
  // have this Linux-only resource guard. The new container worker requires it.
  const probe = path.basename(binary) === 'ffprobe' || args.length === 1
    && ['-version', '--version', '-h', '--help'].includes(args[0]);
  if (process.platform !== 'linux' || probe)
    return { binary, args: [...args], capacityGuard: process.platform === 'linux' ? 'lightweight_probe' : 'unavailable' };
  const waitMs = Math.max(0, timeoutMs - Math.min(1000, Math.ceil(timeoutMs / 10)));
  const configured = process.env.CONTROL_LOCAL_AUDIO_CAPACITY_DIRECTORY;
  const directory = configured || path.join(tmpdir(), `service-road-audio-capacity-${process.getuid()}`);
  if (!path.isAbsolute(directory)) throw new TypeError('Audio capacity directory must be an absolute server-owned path.');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0)
    throw new Error('Audio capacity directory must be private, owned by this runtime, and not a symlink.');
  return {
    binary: '/usr/bin/flock',
    args: ['--exclusive', '--no-fork', '--timeout', String(waitMs / 1000),
      '--conflict-exit-code', '75', directory, binary, ...args],
    capacityGuard: 'linux-flock-process-lifetime-v1'
  };
}

/** Exit 75 can also originate in the executable. It is diagnostic only and
 * never sufficient proof that a job did not run or may be replayed. */
export function localAudioExitError(code, { binary, diagnostic = '', signal = null } = {}) {
  if (code !== 75) return null;
  const error = new Error('Local audio capacity wait expired or the audio tool returned exit 75. Inspect the retained process result before retrying.');
  error.code = 'LOCAL_AUDIO_CAPACITY_OR_TOOL_EXIT_75';
  error.nativeExitCode = code; error.nativeExitSignal = signal;
  error.tool = typeof binary === 'string' ? path.basename(binary) : null;
  error.diagnostic = String(diagnostic).slice(-12000);
  return error;
}
