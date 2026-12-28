// Stops Windows from going to sleep while the worker runs. A small PowerShell program asks
// for it and then waits for its input to close, which happens when the worker ends for any
// reason. Windows drops the request together with that program. No power settings change.
import { spawn } from 'node:child_process';

// 2147483649 = ES_CONTINUOUS + ES_SYSTEM_REQUIRED. The screen may still turn off.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$power = Add-Type -PassThru -Name Power -Namespace Loopy -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
if ($power::SetThreadExecutionState([uint32]2147483649) -eq 0) { exit 1 }
[Console]::Out.WriteLine('awake')
while ($null -ne [Console]::In.ReadLine()) { }
`;

export function keepAwake({ log = () => {} } = {}) {
  if (process.platform !== 'win32') {
    log('--keep-awake only works on Windows.');
    return () => {};
  }
  const child = spawn('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let ending = false;
  child.stdin.on('error', () => {});
  child.stdout.once('data', () => log('Keeping the laptop awake while this runs. Closing the lid can still put it to sleep.'));
  child.on('error', (error) => log(`Could not keep the laptop awake: ${error.message}`));
  child.on('exit', () => { if (!ending) log('The laptop is not being kept awake: the helper program stopped.'); });
  return () => { ending = true; child.stdin.end(); };
}
