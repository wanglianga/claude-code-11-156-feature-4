import { useCallback, useMemo, useRef, useState } from 'react';
import { NetDefinition } from '../core/engine';
import {
  AlgorithmKind,
  FrozenNet,
  QueryValidation,
  ReachabilitySearch,
  SearchStatus,
  Witness,
  makeSnapshot,
  validateGoal,
} from '../core/reachability';

export interface RunStep {
  transitionId: string;
  transitionLabel: string;
  before: number[];
  after: number[];
  /** 每步核对通过的 Pre / 容量摘要 */
  checks: string;
}

export interface QueryRun {
  id: number;
  sourceName: string;
  frozenAt: number;
  algorithm: AlgorithmKind;
  net: FrozenNet;
  search: ReachabilitySearch;
  status: SearchStatus;
}

export interface Verification {
  traceIndex: number;
  steps: RunStep[];
  ok: boolean;
  reason: string | null;
}

let runIdSeq = 0;

/**
 * 可达查询状态机：目标草稿 + 冻结快照 + 增量搜索。
 * 搜索对象是可变的，所有读取发生在件内渲染期；推进动作通过 setState(trigger) 触发重渲染，
 * 继续时沿用同一 search 实例，不重置已计工作与访问表。
 */
export function useReach(getCommitted: () => NetDefinition) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [algorithm, setAlgorithm] = useState<AlgorithmKind>('bidirectional');
  const [run, setRun] = useState<QueryRun | null>(null);
  const [, setTick] = useState(0);
  const [verification, setVerification] = useState<Verification | null>(null);
  const runRef = useRef<QueryRun | null>(null);
  runRef.current = run;

  const committed = getCommitted();
  const places = useMemo(() => committed.nodes.filter((n) => n.kind === 'place'), [committed]);

  /** 字符串目标 → 整数映射；空串视作未填（校验会提示按 0） */
  const goalRecord = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [pid, raw] of Object.entries(values)) {
      if (raw.trim() === '') continue;
      out[pid] = Number(raw);
    }
    return out;
  }, [values]);

  const validation: QueryValidation = useMemo(() => validateGoal(committed, goalRecord), [committed, goalRecord]);

  const setGoalValue = useCallback((placeId: string, raw: string) => {
    setValues((prev) => ({ ...prev, [placeId]: raw }));
  }, []);

  const loadGoalFromDefinitions = useCallback(() => {
    const next: Record<string, string> = {};
    for (const p of places) next[p.id] = String(p.initialMarking);
    setValues(next);
  }, [places]);

  /** 冻结当前已提交定义 + 目标并开始搜索；定义或目标有误时拒绝 */
  const startQuery = useCallback(() => {
    const v = validateGoal(committed, goalRecord);
    if (!v.ok) return { ok: false as const, errors: v.errors };
    const snap = makeSnapshot(committed, goalRecord);
    if (!snap) return { ok: false as const, errors: v.errors };
    const net = new FrozenNet(snap);
    const search = new ReachabilitySearch(net, { algorithm });
    runIdSeq += 1;
    setVerification(null);
    setRun({
      id: runIdSeq,
      sourceName: snap.sourceName,
      frozenAt: snap.frozenAt,
      algorithm,
      net,
      search,
      status: search.status,
    });
    setTick((x) => x + 1);
    return { ok: true as const };
  }, [algorithm, committed, goalRecord]);

  /** 推进若干层；暂停后继续不重置已计工作 */
  const advance = useCallback(
    (layers = 1) => {
      setRun((prev) => {
        if (!prev || prev.status !== 'running') return prev;
        prev.search.step(layers);
        return { ...prev, status: prev.search.status };
      });
      setTick((x) => x + 1);
    },
    [],
  );

  const finish = useCallback(() => {
    setRun((prev) => {
      if (!prev || prev.status !== 'running') return prev;
      prev.search.runToCompletion();
      return { ...prev, status: prev.search.status };
    });
    setTick((x) => x + 1);
  }, []);

  /** 用冻结网独立逐步验证某条见证：从初态执行，核 Pre 与容量；不加载终态截图 */
  const verifyWitness = useCallback((w: Witness) => {
    if (!runRef.current) return;
    const net = runRef.current.net;
    const replay = net.replay(w.trace);
    const steps: RunStep[] = replay.steps.map((s) => ({
      transitionId: s.transitionId,
      transitionLabel: net.transitions.find((t) => t.id === s.transitionId)?.label ?? s.transitionId,
      before: s.before,
      after: s.after,
      checks: summarizeChecks(net, s.transitionId, s.before),
    }));
    setVerification({ traceIndex: runRef.current.search.witnesses.indexOf(w), steps, ok: replay.ok, reason: replay.reason });
  }, []);

  /** 丢弃查询（换目标后可重新开始，旧冻结网仍保留到被清掉为止） */
  const clearRun = useCallback(() => {
    setRun(null);
    setVerification(null);
    setTick((x) => x + 1);
  }, []);

  const activeWitnesses = run?.search.witnesses ?? [];

  return {
    committed,
    places,
    goal: { values },
    goalRecord,
    validation,
    algorithm,
    setAlgorithm,
    setGoalValue,
    loadGoalFromDefinitions,
    run,
    activeWitnesses,
    verification,
    startQuery,
    advance,
    finish,
    verifyWitness,
    clearRun,
  };
}

function summarizeChecks(net: FrozenNet, transitionId: string, marking: number[]): string {
  const t = net.transitions.find((v) => v.id === transitionId);
  if (!t) return '';
  const parts: string[] = [];
  for (let i = 0; i < net.placeIds.length; i++) {
    if (t.pre[i] === 0 && t.post[i] === 0) continue;
    const next = marking[i] - t.pre[i] + t.post[i];
    parts.push(`${net.placeLabels[i]}：m≥Pre ${marking[i]}≥${t.pre[i]} ✓，末态 ${next}/${net.capacities[i]} ✓`);
  }
  return parts.join('；');
}

export type ReachApi = ReturnType<typeof useReach>;
