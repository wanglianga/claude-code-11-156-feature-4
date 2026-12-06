import { describe, it, expect } from 'vitest';
import { Arc, NetDefinition, NetNode, genId } from '../engine';
import { REACH_EXAMPLES, reachFork10Example, reachUnreachableExample, reachReverseRejectExample } from '../examples';
import {
  FrozenNet,
  MAX_CAPACITY,
  MAX_PLACES,
  ReachabilitySearch,
  describeStatus,
  makeSnapshot,
  validateGoal,
} from '../reachability';

function makeDef(nodes: NetNode[], arcs: Arc[], name = 'test'): NetDefinition {
  return { id: genId('p').replace(/^p_/, 'd_'), name, nodes, arcs, createdAt: 0, updatedAt: 0 };
}
function place(id: string, initialMarking: number, capacity = 1): NetNode {
  return { id, kind: 'place', label: id, x: 0, y: 0, initialMarking, capacity };
}
function transition(id: string): NetNode {
  return { id, kind: 'transition', label: id, x: 0, y: 0 };
}
function arc(id: string, source: string, target: string, weight = 1): Arc {
  return { id, source, target, weight };
}
function goal(entries: Record<string, number>): Record<string, number> {
  return { ...entries };
}

/** 便捷：构造快照并搜索到底 */
function solve(def: NetDefinition, g: Record<string, number>, algorithm: 'bfs-forward' | 'bidirectional') {
  const snap = makeSnapshot(def, g);
  expect(snap).not.toBeNull();
  const net = new FrozenNet(snap!);
  const search = new ReachabilitySearch(net, { algorithm });
  const status = search.runToCompletion();
  return { net, search, status };
}

describe('目标定义校验', () => {
  it('目标标记超过容量是定义错误，逐库所列岀', () => {
    const v = validateGoal(makeDef([place('p', 0, 2)], []), goal({ p: 3 }));
    expect(v.ok).toBe(false);
    expect(v.errors.join('')).toContain('超过容量');
  });

  it('超过 12 库所或容量超过 5 拒绝进入查询', () => {
    const places: NetNode[] = [];
    for (let i = 0; i < 13; i++) places.push(place(`p${i}`, 0, 1));
    const v = validateGoal(makeDef(places, []), {});
    expect(v.ok).toBe(false);
    expect(v.errors.join('')).toContain(`上限 ${MAX_PLACES}`);

    const v2 = validateGoal(makeDef([place('p', 0, MAX_CAPACITY + 1)], []), goal({ p: 0 }));
    expect(v2.ok).toBe(false);
    expect(v2.errors.join('')).toContain(`上限 ${MAX_CAPACITY}`);
  });

  it('基础普通网拒绝重复输入弧 / 输出弧', () => {
    const v = validateGoal(
      makeDef([place('p', 1), transition('t')], [arc('a1', 'p', 't'), arc('a2', 'p', 't')]),
      goal({ p: 0 }),
    );
    expect(v.ok).toBe(false);
    expect(v.errors.join('')).toContain('重复输入弧');
  });

  it('未给出的库所按 0 计并给出警告，不阻断', () => {
    const v = validateGoal(makeDef([place('p', 1), place('q', 0)], []), goal({ p: 0 }));
    expect(v.ok).toBe(true);
    expect(v.warnings.join('')).toContain('按 0 计');
  });
});

describe('单向与双向都给同样的最短长度', () => {
  it('分叉 10 支：最短 2 步（进 q10 再进目标），两种算法一致', () => {
    const def = reachFork10Example();
    const forward = solve(def, goal({ g: 1 }), 'bfs-forward');
    const bidir = solve(def, goal({ g: 1 }), 'bidirectional');
    expect(forward.status).toBe('found');
    expect(bidir.status).toBe('found');
    expect(forward.search.witness!.shortestLength).toBe(2);
    expect(bidir.search.witness!.shortestLength).toBe(2);
    expect(forward.search.witness!.trace).toEqual(['t10a', 't10b']);
    expect(bidir.search.witness!.trace).toEqual(['t10a', 't10b']);
  });

  it('分叉网在双向中正向只走到第 2 层，且不把理论容量乘积当已搜数量', () => {
    const def = reachFork10Example();
    const snap = makeSnapshot(def, goal({ g: 1 }))!;
    const net = new FrozenNet(snap);
    const search = new ReachabilitySearch(net, { algorithm: 'bidirectional' });
    search.runToCompletion();
    expect(search.status).toBe('found');
    // 双向在正向第 1 层（10 个分支）就与反向的 q10 相遇，正向从不展开第 2 层
    const fh = search.depthHistogram('forward');
    expect(Math.max(...fh.map((l) => l.depth))).toBe(1);
    const bh = search.depthHistogram('backward');
    expect(Math.max(...bh.map((l) => l.depth))).toBeLessThanOrEqual(1);
    // 真实访问量远小于理论容量乘积
    expect(search.stats.visited).toBeLessThan(20);
    void snap;
  });

  it('多个不可达前驱：双向反向完整扩展 4 层后判不可达，并记录反向被拒/访问', () => {
    const def = reachUnreachableExample();
    const bidir = solve(def, goal({ g: 1 }), 'bidirectional');
    expect(bidir.status).toBe('exhausted');
    expect(bidir.search.witness).toBeNull();
    const bh = bidir.search.depthHistogram('backward');
    // 反向从目标生成 a1..a4（层1）以及 b1..b4（层2）——都来自初态到不了的区域；完整展开后才判不可达
    expect(Math.max(...bh.map((l) => l.depth))).toBe(2);
    expect(bidir.search.stats.visitedBackward).toBe(1 + 4 + 4);
    expect(bidir.search.stats.visitedBackward).toBeGreaterThan(0);
  });

  it('反边拒绝小反例：代数前驱 1 不够消费 Pre=2，反边被拒且不可达', () => {
    const def = reachReverseRejectExample();
    const forward = solve(def, goal({ p: 0 }), 'bfs-forward');
    const bidir = solve(def, goal({ p: 0 }), 'bidirectional');
    expect(forward.status).toBe('exhausted');
    expect(bidir.status).toBe('exhausted');
    // 反向尝试从目标 0 逆推 m前=1，但 1<Pre=2，必须拒绝
    expect(bidir.search.stats.reverseRejections).toBeGreaterThan(0);
  });

  it('初态即目标：最短 0 步，不绕圈', () => {
    const def = makeDef([place('p', 1, 5), transition('self')], [arc('a1', 'p', 'self'), arc('a2', 'self', 'p')]);
    for (const algorithm of ['bfs-forward', 'bidirectional'] as const) {
      const { net, search, status } = solve(def, goal({ p: 1 }), algorithm);
      expect(status).toBe('found');
      expect(search.witness!.shortestLength).toBe(0);
      expect(search.witness!.trace).toEqual([]);
      expect(net.replay(search.witness!.trace).ok).toBe(true);
    }
  });
});

describe('自环与多最短路线', () => {
  it('净零自环可发射但标记不变，相同标记去重、不造成无限搜索', () => {
    const def = makeDef(
      [place('p', 1, 2), transition('grow'), transition('self')],
      [
        arc('inG', 'p', 'grow'), arc('outG', 'grow', 'p'),
        arc('inS', 'p', 'self'), arc('outS', 'self', 'p'),
      ],
    );
    // grow 与 self 的 Pre/Post 都相同（1/1），会生成重复标记；目标 p=2 需要两步
    const defDistinct = makeDef(
      [place('p', 1, 2), transition('inc'), transition('self')],
      [
        arc('inI', 'p', 'inc'), arc('outI', 'inc', 'p', 2), // 净 +1
        arc('inS', 'p', 'self'), arc('outS', 'self', 'p'), // 净 0
      ],
    );
    void def;
    const { search } = solve(defDistinct, goal({ p: 2 }), 'bfs-forward');
    expect(search.status).toBe('found');
    expect(search.stats.duplicates).toBeGreaterThan(0); // 自环产生重复标记被去重
    expect(search.witness!.shortestLength).toBe(1);
  });

  it('多条同长最短路线都被保留且各自可回放验证', () => {
    // 起点一枚标记可走 q1 或 q2，再从各自进目标：两条不同的 2 步最短路线
    const def = makeDef(
      [
        place('s', 1, 1), place('q1', 0, 1), place('q2', 0, 1), place('g', 0, 1),
        transition('a'), transition('b'), transition('c'), transition('d'),
      ],
      [
        arc('a1', 's', 'a'), arc('a2', 'a', 'q1'), arc('c1', 'q1', 'c'), arc('c2', 'c', 'g'),
        arc('b1', 's', 'b'), arc('b2', 'b', 'q2'), arc('d1', 'q2', 'd'), arc('d2', 'd', 'g'),
      ],
    );
    for (const algorithm of ['bfs-forward', 'bidirectional'] as const) {
      const { net, search, status } = solve(def, goal({ g: 1 }), algorithm);
      expect(status).toBe('found');
      expect(search.witness!.shortestLength).toBe(2);
      expect(search.witnesses.length).toBeGreaterThanOrEqual(2);
      for (const w of search.witnesses) {
        expect(net.replay(w.trace).ok).toBe(true);
      }
      const traces = new Set(search.witnesses.map((w) => w.trace.join('>')));
      expect(traces.size).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('见证与独立验证', () => {
  it('见证逐步从初态独立执行并核 Pre 与容量，且与主核心交叉一致', () => {
    const def = reachFork10Example();
    const { net, search } = solve(def, goal({ g: 1 }), 'bidirectional');
    const w = search.witness!;
    const replay = net.replay(w.trace);
    expect(replay.ok).toBe(true);
    expect(replay.steps).toHaveLength(w.shortestLength);
    // 每一步 after 必须等于下一步 before
    for (let i = 1; i < replay.steps.length; i++) {
      expect(replay.steps[i].before).toEqual(replay.steps[i - 1].after);
    }
    expect(net.replay(w.trace).steps.at(-1)!.after).toEqual(net.goal);
    const cross = net.crossCheck(w.trace);
    expect(cross.ok).toBe(true);
  });

  it('反向证据按“近目标→近初态”存储，翻回正向顺序后与正向轨迹衔接', () => {
    const def = reachFork10Example();
    const { net, search } = solve(def, goal({ g: 1 }), 'bidirectional');
    const w = search.witness!;
    expect(w.forwardDepth).toBe(1);
    expect(w.backwardDepth).toBe(1);
    expect(w.reverseEvidence).toHaveLength(1);
    // 反向证据第一条 before 是相遇标记，after 是目标（近目标方向）
    expect(w.reverseEvidence[0].after).toEqual(net.goal);
    expect(w.reverseEvidence[0].before).toEqual(w.meetingMarking);
    // 翻转后（正向顺序）最后一步的 after 应为目标
    const flipped = [...w.reverseEvidence].reverse();
    expect(flipped.at(-1)!.after).toEqual(net.goal);
  });

  it('错误的路线会被回放拒绝（篡改变迁序列）', () => {
    const def = reachFork10Example();
    const { net } = solve(def, goal({ g: 1 }), 'bfs-forward');
    const bad = net.replay(['t10b', 't10a']);
    expect(bad.ok).toBe(false);
    expect(bad.reason).toContain('不可发射');
  });
});

describe('冻结网与源网编辑隔离', () => {
  it('快照冻结初态与目标，源网之后被改不影响已冻结查询回放', () => {
    const def = reachFork10Example();
    const snap = makeSnapshot(def, goal({ g: 1 }))!;
    const net = new FrozenNet(snap);
    const search = new ReachabilitySearch(net, { algorithm: 'bidirectional' });
    search.runToCompletion();
    const trace = search.witness!.trace;
    // 修改源网：把起点容量改成 5、目标清零——已冻结查询仍应可回放
    (def.nodes.find((n) => n.id === 'src') as { capacity: number }).capacity = 5;
    (def.nodes.find((n) => n.id === 'g') as { initialMarking: number }).initialMarking = 0;
    expect(net.capacities).toContain(1);
    expect(net.replay(trace).ok).toBe(true);
  });
});

describe('预算截断只能显示已查范围', () => {
  it('状态上限很小时转为 budget，不能称不可达', () => {
    const def = reachUnreachableExample();
    const { search, status } = solve(def, goal({ g: 1 }), 'bidirectional') as ReturnType<typeof solve>;
    void search;
    expect(status).toBe('exhausted'); // 默认无上限可判定
    // 重新用极小预算构造
    const snap = makeSnapshot(def, goal({ g: 1 }))!;
    const net = new FrozenNet(snap);
    const tiny = new ReachabilitySearch(net, { algorithm: 'bidirectional', maxStates: 3 });
    const s = tiny.runToCompletion();
    expect(s).toBe('budget');
    expect(tiny.partial).toBe(true);
    expect(describeStatus(s)).toContain('不能称不可达');
  });
});

describe('示例网注册', () => {
  it('三个可达示例都在注册表里', () => {
    const keys = REACH_EXAMPLES.map((e) => e.key);
    expect(keys).toEqual(['reach-fork10', 'reach-unreachable', 'reach-reject']);
  });
});

describe('暂停查看前沿并继续（不重置已计工作）', () => {
  it('逐层推进后再继续，统计单调累积且前沿可读', () => {
    const def = reachFork10Example();
    const snap = makeSnapshot(def, goal({ g: 1 }))!;
    const net = new FrozenNet(snap);
    const search = new ReachabilitySearch(net, { algorithm: 'bidirectional' });
    search.step();
    const visitedAfter1 = search.stats.visited;
    const testsAfter1 = search.stats.transitionTests;
    expect(search.frontiers().length).toBe(2);
    expect(search.frontierMarkings('forward').length).toBeGreaterThan(0);
    // 继续：不重建实例、不清零统计
    search.step();
    expect(search.stats.visited).toBeGreaterThanOrEqual(visitedAfter1);
    expect(search.stats.transitionTests).toBeGreaterThanOrEqual(testsAfter1);
    search.runToCompletion();
    expect(search.status).toBe('found');
  });
});

describe('验收关键数值（真实日志，不是容量乘积）', () => {
  it('分叉10例：单向与双向同样最短2步；双向正/反各1层相遇，访问态有限', () => {
    const def = reachFork10Example();
    const fwd = solve(def, goal({ g: 1 }), 'bfs-forward');
    const bi = solve(def, goal({ g: 1 }), 'bidirectional');
    // 两种算法同长
    expect(fwd.search.witness!.shortestLength).toBe(bi.search.witness!.shortestLength);
    // 双向相遇深度
    expect(bi.search.witness!.forwardDepth).toBe(1);
    expect(bi.search.witness!.backwardDepth).toBe(1);
    // 双向真实访问：正向 起点 + 10 分支 = 11；反向 目标 + q10 = 2；合计 13。
    // 反 1 层只有 q10 一条拒绝其余 9 条不可逆分支；13 远小于 Πcap=2^12=4096。
    expect(bi.search.stats.visited).toBe(13);
    expect(bi.search.stats.visitedBackward).toBe(2);
    // 正向 BFS 需展开全部 10 个分支，transitionTests 明显更多
    expect(fwd.search.stats.transitionTests).toBeGreaterThan(bi.search.stats.transitionTests);
  });

  it('反向被拒小反例：返回 null（1 不够消费 Pre=2）而不是凭空生成前驱 1', () => {
    const def = reachReverseRejectExample();
    const snap = makeSnapshot(def, goal({ p: 0 }))!;
    const net = new FrozenNet(snap);
    // 目标 0 代数逆推 m前=1，但需核 Pre=2：必须返回 null
    expect(net.reverse(net.goal, 't')).toBeNull();
  });
});

describe('双向广搜最短性差分校验', () => {
  function mulberry32(a: number) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function randomNet(rng: () => number): { def: NetDefinition; g: Record<string, number> } {
    const nPlaces = 2 + Math.floor(rng() * 2);
    const nodes: NetNode[] = [];
    const arcs: Arc[] = [];
    let aid = 0;
    for (let i = 0; i < nPlaces; i++) {
      const cap = 1 + Math.floor(rng() * 3);
      nodes.push({ id: `p${i}`, kind: 'place', label: `p${i}`, x: 0, y: 0, initialMarking: Math.floor(rng() * (cap + 1)), capacity: cap });
    }
    const nT = 1 + Math.floor(rng() * 3);
    for (let j = 0; j < nT; j++) {
      const tid = `t${j}`;
      nodes.push({ id: tid, kind: 'transition', label: tid, x: 0, y: 0 });
      for (let i = 0; i < nPlaces; i++) {
        if (rng() < 0.5) continue;
        const weight = 1 + Math.floor(rng() * 2);
        if (rng() < 0.6) arcs.push({ id: `a${aid++}`, source: `p${i}`, target: tid, weight });
        else arcs.push({ id: `a${aid++}`, source: tid, target: `p${i}`, weight });
      }
    }
    const g: Record<string, number> = {};
    for (let i = 0; i < nPlaces; i++) g[`p${i}`] = Math.floor(rng() * ((nodes[i] as { capacity: number }).capacity + 1));
    return { def: makeDef(nodes, arcs, 'random'), g };
  }
  function search1(def: NetDefinition, g: Record<string, number>, algorithm: 'bfs-forward' | 'bidirectional') {
    const net = new FrozenNet(makeSnapshot(def, g)!);
    const s = new ReachabilitySearch(net, { algorithm });
    const status = s.runToCompletion();
    return { net, s, status };
  }

  it('300 个随机小网：双向与单向的可达判定与最短长度完全一致', () => {
    const rng = mulberry32(424242);
    let found = 0;
    let mismatches = 0;
    for (let k = 0; k < 300; k++) {
      const { def, g } = randomNet(rng);
      const snap = makeSnapshot(def, g);
      if (!snap) continue;
      const f = search1(def, g, 'bfs-forward');
      const b = search1(def, g, 'bidirectional');
      expect(f.status).toBe(b.status);
      if (f.status === 'found') {
        found += 1;
        expect(f.s.witness!.shortestLength).toBe(b.s.witness!.shortestLength);
        // 双向见证可被独立回放
        expect(b.net.replay(b.s.witness!.trace).ok).toBe(true);
      }
    }
    expect(found).toBeGreaterThan(0); // 样本里确实含可达实例
    expect(mismatches).toBe(0);
  });
});

describe('证据链无缝衔接（点击相遇状态可看正反证据）', () => {
  it('双向见证：正向证据末态=相遇标记，反向证据翻转后首步 before=相遇、末 step after=目标', () => {
    // 用 2 步路线且自身可双向相遇的例子：q10 例正向 1 步、反向 1 步
    const def = reachFork10Example();
    const { net, search } = solve(def, goal({ g: 1 }), 'bidirectional');
    const w = search.witness!;
    expect(w.forwardEvidence.length).toBe(1);
    expect(w.reverseEvidence.length).toBe(1);
    // 正向证据末态 == 相遇
    expect(w.forwardEvidence.at(-1)!.after).toEqual(w.meetingMarking);
    // 反向证据（近目标在前）第一条 after == 目标
    expect(w.reverseEvidence[0].after).toEqual(net.goal);
    expect(w.reverseEvidence[0].before).toEqual(w.meetingMarking);
    // 翻转后拼成正向顺序：首步 before == 相遇
    const flipped = [...w.reverseEvidence].reverse();
    expect(flipped[0].before).toEqual(w.meetingMarking);
    // 完整轨迹回放：相邻 before = 上一 after，终点=目标
    const rep = net.replay(w.trace);
    expect(rep.ok).toBe(true);
    if (rep.steps.length > 1) {
      for (let i = 1; i < rep.steps.length; i++) expect(rep.steps[i].before).toEqual(rep.steps[i - 1].after);
    }
    expect(rep.steps.at(-1)!.after).toEqual(net.goal);
  });

  it('单向见证：反向证据为空，正向前后一致', () => {
    const def = reachFork10Example();
    const { net, search } = solve(def, goal({ g: 1 }), 'bfs-forward');
    const w = search.witness!;
    expect(w.reverseEvidence).toEqual([]);
    expect(w.forwardEvidence.length).toBe(w.trace.length);
    expect(net.replay(w.trace).ok).toBe(true);
  });
});

describe('双向长反向尾部（≥2 步）', () => {
  /** 5 条死胡同分支（宽正向前沿）+ 目标前 4 层反向链（窄反向），共 12 库所 */
  function wideForwardNarrowBackward(): NetDefinition {
    const nodes: NetNode[] = [
      { id: 's', kind: 'place', label: 's', x: 0, y: 0, initialMarking: 1, capacity: 1 },
      { id: 'q', kind: 'place', label: 'q', x: 0, y: 0, initialMarking: 0, capacity: 1 },
      { id: 't0', kind: 'transition', label: 't0', x: 0, y: 0 },
    ];
    const arcs: Arc[] = [arc('a0', 's', 't0'), arc('a1', 't0', 'q')];
    for (let i = 0; i < 5; i++) {
      nodes.push({ id: `d${i}`, kind: 'place', label: `d${i}`, x: 0, y: 0, initialMarking: 0, capacity: 1 });
      nodes.push({ id: `td${i}`, kind: 'transition', label: `td${i}`, x: 0, y: 0 });
      arcs.push(arc(`da${i}`, 'q', `td${i}`), arc(`db${i}`, `td${i}`, `d${i}`));
    }
    for (let i = 1; i <= 4; i++) {
      nodes.push({ id: `y${i}`, kind: 'place', label: `y${i}`, x: 0, y: 0, initialMarking: 0, capacity: 1 });
      nodes.push({ id: `u${i}`, kind: 'transition', label: `u${i}`, x: 0, y: 0 });
    }
    nodes.push({ id: 'g', kind: 'place', label: 'g', x: 0, y: 0, initialMarking: 0, capacity: 1 });
    nodes.push(transition('ug'));
    arcs.push(arc('c0', 'q', 'u1'));
    for (let i = 1; i < 4; i++) arcs.push(arc(`c${2 * i - 1}`, `u${i}`, `y${i}`), arc(`c${2 * i}`, `y${i}`, `u${i + 1}`));
    arcs.push(arc('c7', 'u4', 'y4'), arc('c8', 'y4', 'ug'), arc('c9', 'ug', 'g'));
    return makeDef(nodes, arcs, 'wide-narrow');
  }

  it('双向 fwdD=2 / bwdD=4，反向证据近目标在前，轨迹仍可回放', () => {
    const def = wideForwardNarrowBackward();
    expect(validateGoal(def, { g: 1 }).ok).toBe(true);
    const { net, search } = solve(def, goal({ g: 1 }), 'bidirectional');
    const w = search.witness!;
    expect(w.shortestLength).toBe(6);
    expect(w.forwardDepth).toBe(2);
    expect(w.backwardDepth).toBe(4);
    // 反向证据：存储“近目标→近初态”，所以单元序列以 ug,u4,u3,u2 开头（靠近目标）
    expect(w.reverseEvidence.map((e) => e.transitionId)).toEqual(['ug', 'u4', 'u3', 'u2']);
    // 反向证据第一条 after 必须等于目标
    expect(w.reverseEvidence[0].after).toEqual(net.goal);
    // 正向轨迹（t0,u1 前 2 步）拼接反向尾部后从初态出发可完整回放
    expect(w.trace.slice(0, 2)).toEqual(['t0', 'u1']);
    expect(w.trace.slice(2)).toEqual(['u2', 'u3', 'u4', 'ug']);
    const rep = net.replay(w.trace);
    expect(rep.ok).toBe(true);
    expect(rep.steps.at(-1)!.after).toEqual(net.goal);
    // 与单向同长
    const f = solve(def, goal({ g: 1 }), 'bfs-forward');
    expect(f.search.witness!.shortestLength).toBe(6);
  });
});
