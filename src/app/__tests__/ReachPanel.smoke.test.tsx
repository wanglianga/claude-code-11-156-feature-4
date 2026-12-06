import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ReachPanel } from '../ReachPanel';
import { reachFork10Example } from '../../core/examples';
import { FrozenNet, ReachabilitySearch, makeSnapshot } from '../../core/reachability';

/** 用一个最小的 hook 宿主：SSR 下 hook 不触发 effect，只渲染初始状态。 */
function harness(def = reachFork10Example()) {
  // 用一个轻量 lab 桩：只提供面板读取的字段
  const committed = def;
  const engine = { checkTransition: () => ({ ok: true }) };
  const lab = {
    committed,
    draft: def,
    run: { marking: {}, steps: [] },
    engine,
    selection: null,
    stepVector: {},
    precheck: null,
    lastFailure: null,
    lastTouched: [],
    saveState: 'idle' as const,
    loaded: true,
    setSelection: () => {},
    addNode: () => {},
    moveNode: () => {},
    updateNodeField: () => {},
    addArc: () => ({ ok: true }),
    updateArcWeight: () => {},
    deleteSelection: () => {},
    loadExample: () => {},
    publishDraft: () => ({ ok: true as const }),
    singleFire: () => true,
    setTransitionCount: () => {},
    submitStep: () => true,
    undoLast: () => {},
    resetRun: () => {},
    clearStorage: () => {},
  };
  // 构建一个已完成的查询，让面板展示完整区块
  const reach = buildReach(def);
  return { lab: lab as never, reach };
}

function buildReach(def: ReturnType<typeof reachFork10Example>) {
  const goal: Record<string, number> = {};
  for (const n of def.nodes) if (n.kind === 'place') goal[n.id] = n.id === 'g' ? 1 : 0;
  const net = new FrozenNet(makeSnapshot(def, goal)!);
  const search = new ReachabilitySearch(net, { algorithm: 'bidirectional' });
  search.runToCompletion();
  const w = search.witness!;
  const replay = net.replay(w.trace);
  const verification = {
    traceIndex: 0,
    ok: replay.ok,
    reason: replay.reason,
    steps: replay.steps.map((s) => ({
      transitionId: s.transitionId,
      transitionLabel: net.transitions.find((t) => t.id === s.transitionId)!.label,
      before: s.before,
      after: s.after,
      checks: 'checked',
    })),
  };
  return {
    committed: def,
    places: def.nodes.filter((n) => n.kind === 'place'),
    goal: { values: { g: '1' } },
    goalRecord: goal,
    validation: { ok: true, errors: [], warnings: [], placeCount: 3, transitionCount: 12, capacityProduct: 8 },
    algorithm: 'bidirectional' as const,
    setAlgorithm: () => {},
    setGoalValue: () => {},
    loadGoalFromDefinitions: () => {},
    run: {
      id: 1,
      sourceName: def.name,
      frozenAt: 0,
      algorithm: 'bidirectional' as const,
      net,
      search,
      status: search.status,
    },
    activeWitnesses: search.witnesses,
    verification,
    startQuery: () => ({ ok: true as const }),
    advance: () => {},
    finish: () => {},
    verifyWitness: () => {},
    clearRun: () => {},
  } as never;
}

describe('可达查询面板 SSR 冒烟', () => {
  it('已完成的查询渲染出最短路线、前沿、逐步验证区块', () => {
    const { lab, reach } = harness();
    const html = renderToString(<ReachPanel lab={lab} reach={reach} sourceDirty={false} />);
    expect(html).toContain('精确目标可达查询');
    expect(html).toContain('最短路线');
    expect(html).toContain('前沿 / 相遇证据');
    expect(html).toContain('逐步验证');
    expect(html).toContain('找到最短路线');
    expect(html).toContain('分叉 10 支');
    // 默认展开第 1 条证据：正/反证据区块与相遇标记、翻转提示都在
    expect(html).toContain('收起相遇证据');
    expect(html).toContain('正向证据（从初态执行顺序）');
    expect(html).toContain('反向证据（存储顺序：近目标 → 近初态；播放时须翻回正向顺序）');
  });
});
