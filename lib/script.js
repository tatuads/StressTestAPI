// Roteiro automatico: executa varios testes em sequencia (ex.: smoke -> escadas -> combinada -> spike),
// com pausa entre eles, parada se o smoke reprovar e TPS da carga combinada calculado a partir
// das escadas ja executadas.

const STATUS_LABEL = {
  pendente: 'Pendente', executando: 'Executando', concluido: 'Concluído', pulado: 'Pulado',
  cancelado: 'Cancelado', reprovado: 'Reprovado', erro: 'Erro',
};

export class ScriptRunner {
  constructor({ runner, normalizePlan, loadTest, save }) {
    this.runner = runner;
    this.normalizePlan = normalizePlan;
    this.loadTest = loadTest;
    this.save = save || (() => {});
    this.state = null;
  }

  // Registro persistido do roteiro (sem plano/credenciais): base do relatorio consolidado
  record() {
    const st = this.state;
    const sts = this.status();
    return {
      id: st.id, title: st.title, rehearsal: st.rehearsal, startedAt: st.startedAt, finishedAt: st.finishedAt,
      running: st.running, pauseSec: st.pauseSec, stopReason: sts.stopReason,
      status: st.running ? 'running' : st.stopReason ? 'stopped' : 'completed',
      steps: sts.steps.map(({ summary, ...x }) => x),
    };
  }

  persist() {
    try { this.save(this.record()); } catch (e) { console.error(`[roteiro] falha ao salvar: ${e.message}`); }
  }

  isRunning() { return !!(this.state && this.state.running); }

  // steps: [{ name, plan (mesmo formato do /api/run), gate: bool, autoTps: { from: 'step', cap } | null }]
  // auth: AuthSet com a credencial de cada API usada pelos passos
  async start({ steps, pauseSec, auth, title, rehearsal }) {
    if (this.isRunning()) throw new Error('Já existe um roteiro em execução.');
    if (this.runner.isRunning()) throw new Error('Já existe um teste em execução.');
    const list = (steps || []).filter((s) => s && s.enabled !== false);
    if (!list.length) throw new Error('Roteiro sem passos habilitados.');
    if (list.length > 100) throw new Error('Roteiro com execuções demais (máximo 100).');
    // valida todos os passos antes de comecar (o TPS automatico usa um valor provisorio)
    const prepared = list.map((s, i) => {
      const body = structuredClone(s.plan || {});
      if (s.autoTps) body.plan = { ...body.plan, modeParams: { ...(body.plan?.modeParams || {}), tps: 1 } };
      try {
        const pl = this.normalizePlan(body);
        if (!auth.covers(pl.apis)) throw new Error('há API sem credencial selecionada.');
      } catch (e) {
        throw new Error(`Passo ${i + 1} (${s.name || 'sem nome'}): ${e.message}`);
      }
      return {
        name: String(s.name || `Passo ${i + 1}`).slice(0, 120), body: s.plan, gate: !!s.gate,
        autoTps: s.autoTps ? { cap: Number(s.autoTps.cap) || 500 } : null,
        status: 'pendente', testId: null, note: null, summary: null,
      };
    });
    await auth.prepare();
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    this.state = {
      id: `R${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`,
      rehearsal: !!rehearsal,
      title: String(title || 'Roteiro').slice(0, 120),
      running: true, startedAt: new Date().toISOString(), finishedAt: null,
      pauseSec: Math.max(0, Math.min(1800, Number(pauseSec) || 0)),
      pauseUntil: null, current: -1, stopRequested: null, stopReason: null,
      steps: prepared, auth,
    };
    this.persist();
    this.loop().catch((e) => {
      if (this.state.auth) { this.state.auth.dispose(); this.state.auth = null; }
      this.state.stopReason = `Erro no roteiro: ${e.message}`;
      this.state.running = false;
      this.state.finishedAt = new Date().toISOString();
      this.persist();
    });
  }

  stop(reason = 'Roteiro interrompido pelo usuário') {
    if (!this.isRunning()) return;
    this.state.stopRequested = reason;
    this.runner.stop(reason);
  }

  async sleep(ms) {
    const until = Date.now() + ms;
    while (Date.now() < until && !this.state.stopRequested) await new Promise((r) => setTimeout(r, 250));
  }

  autoTps(step) {
    // menor TPS maximo sustentado entre as APIs do passo, nas escadas ja executadas neste roteiro
    const apis = step.body?.plan?.apis || [];
    const found = {};
    for (const s of this.state.steps) {
      if (!s.testId || s.status === 'erro') continue;
      const t = this.loadTest(s.testId);
      if (!t || t.plan.mode !== 'step') continue;
      for (const a of t.plan.apis) {
        const v = t.analysis?.perApi?.[a]?.maxSustainedTps;
        if (v != null) found[a] = Math.max(found[a] ?? 0, v);
      }
    }
    const vals = apis.map((a) => found[a]).filter((v) => v != null);
    if (vals.length < apis.length || !vals.length) return null;
    return Math.min(step.autoTps.cap, ...vals);
  }

  async loop() {
    const st = this.state;
    for (let i = 0; i < st.steps.length; i++) {
      const step = st.steps[i];
      if (st.stopRequested) { step.status = 'cancelado'; continue; }
      st.current = i;
      const body = structuredClone(step.body);
      if (step.autoTps) {
        const tps = this.autoTps(step);
        if (tps == null) {
          step.status = 'pulado';
          step.note = 'Nenhuma escada anterior sustentou um estágio para todas as APIs deste passo: TPS automático indisponível.';
          continue;
        }
        body.plan.modeParams = { ...body.plan.modeParams, tps };
        body.plan.name = `${step.name} (${tps} TPS automático)`;
        step.note = `TPS automático: ${tps} (menor máximo sustentado das escadas, limitado a ${step.autoTps.cap}).`;
      }
      body.plan.name = body.plan.name || step.name;
      body.plan.description = [body.plan.description, `Roteiro "${st.title}", passo ${i + 1}/${st.steps.length}.`].filter(Boolean).join(' ');
      let plan;
      try {
        plan = this.normalizePlan(body);
        step.status = 'executando';
        step.testId = await this.runner.start(plan, st.auth);
        this.persist();
      } catch (e) {
        step.status = 'erro';
        step.note = e.message;
        st.stopRequested = `Passo ${i + 1} não iniciou: ${e.message}`;
        this.persist();
        continue;
      }
      while (this.runner.isRunning()) await new Promise((r) => setTimeout(r, 500));
      const t = this.loadTest(step.testId);
      if (!t) { step.status = 'erro'; step.note = 'Resultado não encontrado.'; continue; }
      const per = t.analysis?.perApi || {};
      step.summary = Object.fromEntries(Object.entries(per).map(([a, x]) => [a, {
        maxSustainedTps: x.maxSustainedTps, verdict: x.verdict, successPct: x.totals?.successPct,
        p95: t.stages[t.stages.length - 1]?.apis?.[a]?.latency?.p95 ?? null,
      }]));
      const allPass = t.stages.length > 0 && t.stages.every((s) => Object.values(s.apis).every((m) => m.pass));
      if (t.status === 'stopped' && st.stopRequested) {
        step.status = 'cancelado';
      } else if (step.gate && !allPass) {
        step.status = 'reprovado';
        st.stopRequested = `Passo de verificação "${step.name}" reprovado: roteiro interrompido para não aplicar carga com problema básico (credencial, massa, rede ou latência).`;
      } else {
        step.status = 'concluido';
        if (t.status === 'stopped') step.note = [step.note, t.stopReason].filter(Boolean).join(' ');
      }
      this.persist();
      const hasNext = st.steps.slice(i + 1).some((s) => s.status === 'pendente');
      if (hasNext && !st.stopRequested && st.pauseSec) {
        st.pauseUntil = new Date(Date.now() + st.pauseSec * 1000).toISOString();
        await this.sleep(st.pauseSec * 1000);
        st.pauseUntil = null;
      }
    }
    st.current = -1;
    st.running = false;
    st.finishedAt = new Date().toISOString();
    st.stopReason = st.stopRequested || null;
    // os segredos so ficam em memoria enquanto o roteiro roda
    st.auth.dispose();
    st.auth = null;
    this.persist();
  }

  status() {
    const st = this.state;
    if (!st) return { running: false };
    return {
      id: st.id, rehearsal: st.rehearsal, title: st.title, running: st.running, startedAt: st.startedAt, finishedAt: st.finishedAt,
      pauseSec: st.pauseSec, pauseUntil: st.pauseUntil, current: st.current, stopReason: st.stopReason || st.stopRequested,
      steps: st.steps.map((s) => ({
        name: s.name, status: s.status, statusLabel: STATUS_LABEL[s.status], testId: s.testId, note: s.note, summary: s.summary,
        gate: s.gate, auto: !!s.autoTps, mode: s.body?.plan?.mode, apis: s.body?.plan?.apis,
      })),
    };
  }
}
