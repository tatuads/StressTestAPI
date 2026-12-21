// Impede que a maquina entre em suspensao enquanto um teste/roteiro roda (ex.: notebook as 2h).
// Windows/WSL: SetThreadExecutionState via Python do Windows (ctypes) ou PowerShell. Linux: systemd-inhibit.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

// Dentro de container (Docker) nao ha como segurar a suspensao do host.
const inContainer = () => process.env.STO_IN_DOCKER === '1' || fs.existsSync('/.dockerenv');

const isWsl = () => {
  try { return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8')); } catch { return false; }
};

// ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_AWAYMODE_REQUIRED, renovado a cada 20s; termina sozinho
// em 12h no pior caso. O processo e encerrado com kill() no fim do teste (o Windows libera o estado).
const FLAGS = 2147483715;
const PY = `import ctypes,time
k=ctypes.windll.kernel32
end=time.time()+12*3600
while time.time()<end:
    k.SetThreadExecutionState(${FLAGS})
    time.sleep(20)`;
const PS = `Add-Type -Namespace W -Name P -MemberDefinition @"
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);
"@
$end=(Get-Date).AddHours(12)
while ((Get-Date) -lt $end) { [W.P]::SetThreadExecutionState([uint32]${FLAGS}) | Out-Null; Start-Sleep -Seconds 20 }`;

export class KeepAwake {
  constructor() { this.proc = null; this.reason = null; this.error = null; this.method = null; }

  get active() { return !!this.proc; }

  start(reason) {
    this.reason = reason;
    if (this.proc) return;
    if (inContainer()) {
      this.method = null;
      this.error = 'Rodando em Docker: o app não consegue impedir a suspensão da máquina. Configure o Windows para não suspender durante o teste.';
      return;
    }
    const candidates = [];
    if (process.platform === 'win32' || isWsl()) {
      // 1o Python do Windows (ctypes), 2o PowerShell
      candidates.push([process.platform === 'win32' ? 'python' : 'python.exe', ['-c', PY], 'Python do Windows']);
      candidates.push(['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS], 'PowerShell']);
    } else if (process.platform === 'linux') {
      candidates.push(['systemd-inhibit', ['--what=sleep:idle', '--who=StressTestAPI', `--why=${reason}`, 'sleep', 'infinity'], 'systemd-inhibit']);
    } else if (process.platform === 'darwin') {
      candidates.push(['caffeinate', ['-ims'], 'caffeinate']);
    }
    const tryNext = (i) => {
      if (i >= candidates.length) {
        this.proc = null;
        this.method = null;
        this.error = 'Não foi possível impedir a suspensão da máquina: configure o Windows para não suspender durante o teste.';
        return;
      }
      const [cmd, args, label] = candidates[i];
      let p;
      try { p = spawn(cmd, args, { stdio: 'ignore' }); } catch { return tryNext(i + 1); }
      const t0 = Date.now();
      this.proc = p;
      this.method = label;
      this.error = null;
      const fail = () => { if (this.proc === p) { this.proc = null; tryNext(i + 1); } };
      p.on('error', fail);
      // saiu sozinho em menos de 10s: metodo indisponivel, tenta o proximo
      p.on('exit', () => { if (this.proc === p && Date.now() - t0 < 10000) fail(); else if (this.proc === p) this.proc = null; });
    };
    tryNext(0);
  }

  stop() {
    const p = this.proc;
    this.proc = null;
    if (p) { try { p.kill(); } catch { /* ja saiu */ } }
  }
}
