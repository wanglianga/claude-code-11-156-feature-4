import { Arc, NetDefinition, NetNode, genId } from './engine';

function def(name: string, nodes: NetNode[], arcs: Arc[]): NetDefinition {
  const now = Date.now();
  return { id: genId('p').replace(/^p_/, 'net_'), name, nodes, arcs, createdAt: now, updatedAt: now };
}

const P = (id: string, label: string, x: number, y: number, initialMarking: number, capacity: number): NetNode => ({
  id, kind: 'place', label, x, y, initialMarking, capacity,
});
const T = (id: string, label: string, x: number, y: number): NetNode => ({
  id, kind: 'transition', label, x, y,
});
const A = (source: string, target: string, weight = 1): Arc => ({ id: genId('a'), source, target, weight });

/** 两满库所交换：各自单发超容，合成一步原子成功 */
export function swapExample(): NetDefinition {
  return def(
    '满容交换（并发步语义）',
    [
      P('p1', 'P1 满 1/1', 180, 160, 1, 1),
      P('p2', 'P2 满 1/1', 480, 160, 1, 1),
      T('t1', 'T1 P1→P2', 330, 90),
      T('t2', 'T2 P2→P1', 330, 240),
    ],
    [
      A('p1', 't1'), A('t1', 'p2'),
      A('p2', 't2'), A('t2', 'p1'),
    ],
  );
}

/** 一库所 1 枚、两条各耗 1 的变迁：不能同发，次数 2 也失败 */
export function conflictExample(): NetDefinition {
  return def(
    '资源冲突（短缺解释）',
    [
      P('p', 'P 1/5', 330, 170, 1, 5),
      T('tA', 'TA 耗 1', 180, 300),
      T('tB', 'TB 耗 1', 480, 300),
    ],
    [A('p', 'tA'), A('p', 'tB')],
  );
}

/** 无输入生产者 / 无输出消费者 + 容量边界 */
export function producerConsumerExample(): NetDefinition {
  return def(
    '生产者 / 消费者',
    [
      P('buf', '缓冲 2/5', 360, 180, 2, 5),
      T('prod', '生产者（无输入）', 160, 180),
      T('cons', '消费者（无输出）', 580, 180),
    ],
    [A('prod', 'buf', 3), A('buf', 'cons', 2)],
  );
}

/** 净零自环：零标记时禁用，强调自环输入资格不省略 */
export function selfLoopExample(): NetDefinition {
  return def(
    '净零自环资格',
    [
      P('p', 'P 0/5', 360, 150, 0, 5),
      T('t', '自环变迁', 360, 300),
    ],
    [A('p', 't'), A('t', 'p')],
  );
}

export function defaultNet(): NetDefinition {
  return swapExample();
}

export const EXAMPLES: Array<{ key: string; title: string; build: () => NetDefinition }> = [
  { key: 'swap', title: '满容交换（并发步）', build: swapExample },
  { key: 'conflict', title: '资源冲突', build: conflictExample },
  { key: 'pc', title: '生产者/消费者', build: producerConsumerExample },
  { key: 'selfloop', title: '净零自环', build: selfLoopExample },
];

/* ------------------------------------------------------------------ */
/* 可达查询示例（≤12 库所、容量 ≤5 的基础普通网）                       */
/* ------------------------------------------------------------------ */

/**
 * 分叉 10 支：初态 src 只有 1 枚标记，10 条变迁各自消耗它、分别把标记
 * 送入 q1..q9 / q10；只有 q10 能再发一步进目标 g。其余 9 支都是死胡同。
 * 正向会先铺开 10 个并列状态，唯一离目标近的分支要多走一步；
 * 双向从 g 反推立刻得到 q10，两次前向层即可相遇。
 */
export function reachFork10Example(): NetDefinition {
  const nodes: NetNode[] = [
    P('src', '起点 1/1', 80, 300, 1, 1),
    P('q10', '支路10', 980, 90, 0, 1),
    P('g', '目标 G', 1120, 90, 0, 1),
  ];
  const arcs: Arc[] = [A('src', 't10a'), A('t10a', 'q10'), A('q10', 't10b'), A('t10b', 'g')];
  const transitions: NetNode[] = [T('t10a', '分支10 进 q10', 560, 90), T('t10b', 'q10→G', 1050, 20)];
  for (let i = 1; i <= 9; i++) {
    nodes.push(P(`q${i}`, `支路${i}`, 120 + i * 82, 520, 0, 1));
    transitions.push(T(`t${i}`, `分支${i}`, 150 + i * 70, 430));
    arcs.push(A('src', `t${i}`), A(`t${i}`, `q${i}`));
  }
  nodes.push(...transitions);
  return def('可达示例：分叉 10 支仅一支进目标', nodes, arcs);
}

/**
 * 目标有多条来自初态不可达区域的前驱：a1..a4 都能一步到 g，
 * 但它们只由 b1..b4 产生，而 b1..b4 没有任何输入、初态又为空。
 * 反向会从 g 生成 4 个 a 前驱（第 1 层）与 4 个 b 前驱（第 2 层）——初态根本到不了，
 * 完整展开后才确认与正向访问表无交集、判不可达。前向仅有孤立的 s，不会触及这些标记。
 */
export function reachUnreachableExample(): NetDefinition {
  const nodes: NetNode[] = [P('s', '起点 1/1', 90, 300, 1, 1), P('g', '目标 G', 1120, 300, 0, 1)];
  const arcs: Arc[] = [];
  for (let i = 1; i <= 4; i++) {
    nodes.push(P(`a${i}`, `前驱 a${i}`, 300 + i * 110, 140, 0, 1));
    nodes.push(P(`b${i}`, `上游 b${i}`, 300 + i * 110, 520, 0, 1));
    nodes.push(T(`ti${i}`, `a${i}→G`, 700 + i * 90, 220));
    nodes.push(T(`seed${i}`, `b${i}→a${i}`, 300 + i * 110, 330));
    arcs.push(A(`a${i}`, `ti${i}`), A(`ti${i}`, 'g'), A(`b${i}`, `seed${i}`), A(`seed${i}`, `a${i}`));
  }
  return def('可达示例：多个不可达前驱', nodes, arcs);
}

/**
 * 反边拒绝小反例：1 库所 cap1、变迁 Pre=2 Post=1、目标 0。
 * 代数逆推 m前 = 0 − 1 + 2 = 1，但 1 不够消费 Pre=2，必须拒绝这条反边。
 * 正向也因 Pre=2 > m=1 无法发射，最终不可达。
 */
export function reachReverseRejectExample(): NetDefinition {
  return def(
    '可达示例：反边拒绝（Pre 不足）',
    [P('p', 'P（1/1，需 2 才能发）', 360, 180, 1, 1), T('t', 'T：Pre 2 / Post 1', 360, 320)],
    [A('p', 't', 2), A('t', 'p', 1)],
  );
}

export const REACH_EXAMPLES: Array<{ key: string; title: string; build: () => NetDefinition }> = [
  { key: 'reach-fork10', title: '分叉 10 支', build: reachFork10Example },
  { key: 'reach-unreachable', title: '不可达前驱', build: reachUnreachableExample },
  { key: 'reach-reject', title: '反边拒绝', build: reachReverseRejectExample },
];
