// Windows only: puts this command into a job object, which ends all its members when it is closed. Whatever the program
// starts is in it too, so nothing of it outlives the command, however that ends. Node cannot call Windows for this, so a
// small helper does, compiled once for a user by the C# compiler that is part of Windows. It gets a process number only.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// The helper holds the only handle of the job, and lets go of it when the command's process has ended: before that, the
// closing job would end the command with exit code 0. 0x100101: wait for it, set its limits, end it. 144 bytes are the
// limits of class 9, and 0x2000 at byte 16 is "end the members when the job is closed".
const HELPER = `
using System;
using System.Runtime.InteropServices;
static class Job {
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] limits, int length);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint time);
  static int Main(string[] args) {
    IntPtr command = OpenProcess(0x100101, false, int.Parse(args[0]));
    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    byte[] limits = new byte[144];
    BitConverter.GetBytes(0x2000).CopyTo(limits, 16);
    if (!SetInformationJobObject(job, 9, limits, limits.Length) || !AssignProcessToJobObject(job, command)) return 1;
    Console.Write("ok");
    WaitForSingleObject(command, 0xFFFFFFFF);
    return 0;
  }
}
`

/** The compiled helper. Two commands may make it at once, so each makes its own and then gives it its name. */
function helperFile() {
  const folder = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'keystore-run')
  const file = join(folder, `${createHash('sha256').update(HELPER).digest('hex').slice(0, 16)}.exe`)
  if (existsSync(file)) return file
  mkdirSync(folder, { recursive: true })
  const cwd = mkdtempSync(join(folder, 'new-'))
  try {
    writeFileSync(join(cwd, 'job.cs'), HELPER)
    const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    // `winexe`: a console program would get Ctrl+Break too, and its end would be the end of the command.
    spawnSync(compiler, ['/nologo', '/target:winexe', '/out:job.exe', 'job.cs'], { cwd, stdio: 'ignore', windowsHide: true, timeout: 30_000 })
    try {
      renameSync(join(cwd, 'job.exe'), file)
    } catch (error) {
      // The other command was first, and its helper runs already.
      if (!existsSync(file)) throw error
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 })
  }
  return file
}

/** Resolves when this process is in the job. The helper stays until this process has ended, and does not keep it. */
export async function endTogether() {
  let helper
  try {
    helper = spawn(helperFile(), [String(process.pid)], { stdio: ['ignore', 'pipe', 'ignore'] })
    await new Promise((resolve, reject) => {
      helper.once('error', reject)
      helper.once('exit', reject)
      helper.stdout.once('data', (piece) => (String(piece).trim() === 'ok' ? resolve() : reject()))
      setTimeout(reject, 10_000).unref()
    })
  } catch {
    throw { exit: 70, say: 'the small helper that ends what the program leaves on Windows could not be made or did not answer, so nothing was started.' }
  } finally {
    // Not killed when it does not answer: it may hold the job by now, and this process would end with exit code 0.
    helper?.unref()
    helper?.stdout.unref()
  }
}
