/**
 * 精确目标可达查询（Reachability Query）。
 *
 * 适用范围：至多 12 个库所、容量各不超过 5 的“基础普通网”（每对（变迁,库所）
 * 至多一条输入弧和一条输出弧；无重复弧）。冻结初态与完整目标标记。
 *
 * 关键约束（与执行核心一致，独立实现一遍以便反向校验）：
 * - 每步只发一个变迁一次（次数恒为 1），不使用基础并发步缩短步数，自环也记为 1 步；
 * - 可发射当且仅当对每个库所同时满足 m >= Pre 且 m - Pre + Post <= cap；
 * - 自环 / 无变化发射允许存在（净零自环仍是 1 步），但相同标记去重；
 * - 图坐标与轨迹文字不属于状态，状态只由库所标记向量组成。
 *
 * 两种搜索组织：
 * - 单向广搜（bfs-forward）：只保正向一侧来源，最短且完备，但可能走大量无关枝。
 * - 双向广搜（bidirectional）：同时从初态正向、从目标反向扩展，按“哪一侧当前层更小”
 *   选择展开。分叉 10 条且只有一支再走一步到目标时，反向一层即在目标前驱 q10
 *   与正向第 1 层相遇，正向无需再展开第 2 层；单向则要铺完 10 个分支后再走第 2 层。
 *   目标来自不可达区域时，反向会生成 a、b 两层前驱（初态根本到不了），
 *   必须完整展开侧表、确认与正向访问表无交集，才可判定不可达。
 *
 * 反边构造与校验（双向用）：
 * - 反边由 m前 = m后 - Post + Pre 构造，并完整校验 m前界（0 ≤ m前 ≤ cap）、
 *   每条 Pre（m前 >= Pre）以及 m后 − Pre + Post 恰好等于给定 m后；
 *   任一项失败即拒绝（计入“反向被拒”），不会凭空生成初态到不了的前驱。
 * - 反向可能生成初态根本到不了的标记；因此只有当同一完整标记向量也在正向
 *   访问表中出现（按完整向量比对，不是哈希碰撞）时才构成相遇，且层界参与判定。
 *
 * 见证：命中目标（单向）或正反向相遇（双向）时，存下每一步的变迁与完整前后标记；
 * 正向证据与反向证据分开保存。反向链按“近目标 → 近初态”存储，组成路线时
 * 翻回正向执行顺序。验证路线必须逐步从初态独立执行并核 Pre 与容量，不加载终态截图。
 */

import { NetDefinition, NetEngine, PlaceNode, TransitionNode, isNonNegInt, isPosInt } from './engine';

/* ------------------------------------------------------------------ */
/* 范围与校验                                                          */
/* ------------------------------------------------------------------ */

export const MAX_PLACES = 12;
export const MAX_CAPACITY = 5;

export type AlgorithmKind = 'bfs-forward' | 'bidirectional';

export interface QuerySnapshot {
  /** 冻结后的实验定义副本；查询过程中不随源网编辑而变 */
  def: NetDefinition;
  placeIds: string[];
  placeLabels: string[];
  initial: number[];
  capacities: number[];
  goal: number[];
  /** 源定义 id / 名称，用于界面显示“查询的是哪张冻结网” */
  sourceName: string;
  frozenAt: number;
}

export interface QueryValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  placeCount: number;
  transitionCount: number;
  /** 理论状态上限 Πcap（仅用于提示，绝不当作“已搜数量”） */
  capacityProduct: number;
}

/** 基础普通网结构：每对（变迁,库所）至多一条 Pre、一条 Post */
function basicNetErrors(def: NetDefinition): string[] {
  const errors: string[] = [];
  const preSeen = new Map<string, number>();
  const postSeen = new Map<string, number>();
  for (const arc of def.arcs) {
    const src = def.nodes.find((n) => n.id === arc.source);
    const dst = def.nodes.find((n) => n.id === arc.target);
    if (!src || !dst || src.kind === dst.kind) continue;
    const key = src.kind === 'place' ? `${dst.id}|${src.id}` : `${src.id}|${dst.id}`;
    if (src.kind === 'place') {
      preSeen.set(key, (preSeen.get(key) ?? 0) + 1);
    } else {
      postSeen.set(key, (postSeen.get(key) ?? 0) + 1);
    }
  }
  for (const [key, count] of preSeen) {
    if (count > 1) errors.push(`基础普通网不允许重复输入弧：${key.split('|').join(' ← ')} 有 ${count} 条`);
  }
  for (const [key, count] of postSeen) {
    if (count > 1) errors.push(`基础普通网不允许重复输出弧：${key.split('|').join(' → ')} 有 ${count} 条`);
  }
  return errors;
}

/** 完整校验目标与范围；针对单个库所的差错全部列出，不做部分接受 */
export function validateGoal(def: NetDefinition, goal: Record<string, number>): QueryValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const places = def.nodes.filter((n): n is PlaceNode => n.kind === 'place');
  const transitions = def.nodes.filter((n): n is TransitionNode => n.kind === 'transition');

  if (places.length > MAX_PLACES) errors.push(`库所数 ${places.length} 超过范围上限 ${MAX_PLACES}`);
  let capacityProduct = 1;
  for (const p of places) {
    if (!isPosInt(p.capacity)) {
      errors.push(`${p.label}：容量必须为正整数`);
      continue;
    }
    if (p.capacity > MAX_CAPACITY) errors.push(`${p.label}：容量 ${p.capacity} 超过上限 ${MAX_CAPACITY}`);
    if (!isNonNegInt(p.initialMarking)) {
      errors.push(`${p.label}：初始标记必须为非负整数`);
    } else if (p.initialMarking > p.capacity) {
      errors.push(`${p.label}：初始标记 ${p.initialMarking} 超过容量 ${p.capacity}`);
    }
    capacityProduct *= p.capacity;
  }

  const placesById = new Map(places.map((p) => [p.id, p]));
  for (const [rawId, value] of Object.entries(goal)) {
    const place = placesById.get(rawId);
    if (!place) {
      errors.push(`目标引用了不存在的库所 ${rawId}`);
      continue;
    }
    if (!isNonNegInt(value)) {
      errors.push(`${place.label}：目标标记必须为非负整数`);
      continue;
    }
    if (isPosInt(place.capacity) && value > place.capacity) {
      errors.push(`${place.label}：目标标记 ${value} 超过容量 ${place.capacity}（定义错误）`);
    }
  }
  for (const p of places) {
    if (!(p.id in goal)) warnings.push(`${p.label}：未给出目标，按 0 计`);
  }
  errors.push(...basicNetErrors(def));

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    placeCount: places.length,
    transitionCount: transitions.length,
    capacityProduct,
  };
}

/** 用冻结定义与目标建立查询快照；范围校验不通过则返回 null */
export function makeSnapshot(def: NetDefinition, goal: Record<string, number>, now = Date.now()): QuerySnapshot | null {
  if (!validateGoal(def, goal).ok) return null;
  const places = def.nodes.filter((n): n is PlaceNode => n.kind === 'place');
  return {
    def: structuredClone(def),
    placeIds: places.map((p) => p.id),
    placeLabels: places.map((p) => p.label),
    initial: places.map((p) => p.initialMarking),
    capacities: places.map((p) => p.capacity),
    goal: places.map((p) => goal[p.id] ?? 0),
    sourceName: def.name,
    frozenAt: now,
  };
}

/* ------------------------------------------------------------------ */
/* 冻结网的独立执行视图                                                */
/* ------------------------------------------------------------------ */

export interface FrozenTransition {
  id: string;
  label: string;
  pre: number[];
  post: number[];
}

export interface StepRecord {
  transitionId: string;
  before: number[];
  after: number[];
}

export interface FireRejection {
  placeIndex: number;
  pre: number;
  post: number;
  marking: number;
  capacity: number;
  kind: 'shortfall' | 'overflow';
}

export interface FireResult {
  ok: boolean;
  after: number[];
  rejections: FireRejection[];
}

export class FrozenNet {
  readonly placeIds: string[];
  readonly placeLabels: string[];
  readonly capacities: number[];
  readonly initial: number[];
  readonly goal: number[];
  readonly transitions: FrozenTransition[];
  private readonly transitionIndex: Map<string, FrozenTransition>;

  constructor(readonly snapshot: QuerySnapshot) {
    this.placeIds = [...snapshot.placeIds];
    this.placeLabels = [...snapshot.placeLabels];
    this.capacities = [...snapshot.capacities];
    this.initial = [...snapshot.initial];
    this.goal = [...snapshot.goal];

    const idxOf = new Map(snapshot.placeIds.map((id, i) => [id, i]));
    const nodeById = new Map(snapshot.def.nodes.map((n) => [n.id, n]));
    const transitions = snapshot.def.nodes.filter((n): n is TransitionNode => n.kind === 'transition');
    const preByT = new Map<string, number[]>();
    const postByT = new Map<string, number[]>();
    for (const t of transitions) {
      preByT.set(t.id, new Array(snapshot.placeIds.length).fill(0));
      postByT.set(t.id, new Array(snapshot.placeIds.length).fill(0));
    }
    for (const arc of snapshot.def.arcs) {
      const src = nodeById.get(arc.source);
      const dst = nodeById.get(arc.target);
      if (!src || !dst || src.kind === dst.kind) continue;
      if (src.kind === 'place' && dst.kind === 'transition') {
        const i = idxOf.get(src.id);
        if (i !== undefined) preByT.get(dst.id)![i] = arc.weight;
      } else if (src.kind === 'transition' && dst.kind === 'place') {
        const i = idxOf.get(dst.id);
        if (i !== undefined) postByT.get(src.id)![i] = arc.weight;
      }
    }
    this.transitions = transitions.map((t) => ({
      id: t.id,
      label: t.label,
      pre: preByT.get(t.id)!,
      post: postByT.get(t.id)!,
    }));
    this.transitionIndex = new Map(this.transitions.map((t) => [t.id, t]));
  }

  key(marking: number[]): string {
    return marking.join(',');
  }

  initialKey(): string {
    return this.key(this.initial);
  }

  goalKey(): string {
    return this.key(this.goal);
  }

  /** 单次发射一个变迁：返回新标记或失败原因（不修改输入） */
  fire(marking: number[], transitionId: string): FireResult {
    const t = this.transitionIndex.get(transitionId);
    if (!t) return { ok: false, after: [], rejections: [] };
    const after = marking.slice();
    const rejections: FireRejection[] = [];
    for (let i = 0; i < this.placeIds.length; i++) {
      const pre = t.pre[i];
      const post = t.post[i];
      const m = marking[i];
      const next = m - pre + post;
      after[i] = next;
      if (m < pre) rejections.push({ placeIndex: i, pre, post, marking: m, capacity: this.capacities[i], kind: 'shortfall' });
      else if (next > this.capacities[i]) rejections.push({ placeIndex: i, pre, post, marking: m, capacity: this.capacities[i], kind: 'overflow' });
    }
    return rejections.length > 0 ? { ok: false, after, rejections } : { ok: true, after, rejections: [] };
  }

  /**
   * 反向一条边：给定 m后，由变迁 t 反推 m前 = m后 - Post + Pre，
   * 完整校验三个条件；任一失败返回 null（计入反向被拒）。
   *  1) m后 与 m前 都在 0..cap 界内
   *  2) 每条 Pre：m前[i] >= Pre
   *  3) m后 - Pre + Post 恰好等于给定 m后（与正向执行结果一致）
   */
  reverse(mAfter: number[], transitionId: string): number[] | null {
    const t = this.transitionIndex.get(transitionId);
    if (!t) return null;
    for (let i = 0; i < this.placeIds.length; i++) {
      if (!(mAfter[i] >= 0 && mAfter[i] <= this.capacities[i])) return null;
    }
    const before = new Array<number>(this.placeIds.length);
    for (let i = 0; i < this.placeIds.length; i++) {
      const pre = t.pre[i];
      const post = t.post[i];
      const b = mAfter[i] - post + pre;
      if (b < 0 || b > this.capacities[i]) return null;
      if (b < pre) return null;
      if (b - pre + post !== mAfter[i]) return null;
      before[i] = b;
    }
    return before;
  }

  /**
   * 独立逐步验证一条路线：从冻结初态出发，每步只用“单变迁次数 1”的发射，
   * 核 Pre 与容量，不加载终态截图。返回逐步记录，命中目标才算 ok。
   */
  replay(trace: string[]): { ok: boolean; failedAt: number; reason: string | null; steps: StepRecord[] } {
    const steps: StepRecord[] = [];
    const marking = this.initial.slice();
    for (let k = 0; k < trace.length; k++) {
      const tid = trace[k];
      const t = this.transitionIndex.get(tid);
      if (!t) return { ok: false, failedAt: k, reason: `第 ${k + 1} 步找不到变迁 ${tid}`, steps };
      const before = marking.slice();
      const res = this.fire(marking, tid);
      if (!res.ok) {
        const r = res.rejections[0];
        const reason =
          `第 ${k + 1} 步「${t.label}」不可发射：` +
          `${r.kind === 'shortfall' ? '短缺' : '超容'} · ${this.placeLabels[r.placeIndex]} ` +
          `现有 ${r.marking}，Pre=${r.pre}，Post=${r.post}，容量=${r.capacity}`;
        return { ok: false, failedAt: k, reason, steps };
      }
      for (let i = 0; i < marking.length; i++) marking[i] = res.after[i];
      steps.push({ transitionId: tid, before, after: marking.slice() });
    }
    const reached = this.key(marking) === this.goalKey();
    return {
      ok: reached,
      failedAt: reached ? -1 : trace.length,
      reason: reached ? null : '执行完毕，但最终标记不等于目标',
      steps,
    };
  }

  /**
   * 用主执行核心（NetEngine，单变迁次数 1）对同一冻结定义做独立交叉验证。
   * 与 replay 使用两套独立实现，逐步对照标记，发现任何偏差即失败。
   */
  crossCheck(trace: string[]): { ok: boolean; mismatchAt: number; steps: StepRecord[] } {
    const engine = new NetEngine(this.snapshot.def);
    let run = engine.initialRun();
    const steps: StepRecord[] = [];
    for (let k = 0; k < trace.length; k++) {
      const before = this.placeIds.map((pid) => run.marking[pid] ?? 0);
      const out = engine.applyStep(run, { [trace[k]]: 1 }, 0);
      if (!out) return { ok: false, mismatchAt: k, steps };
      run = out.run;
      const after = this.placeIds.map((pid) => run.marking[pid] ?? 0);
      steps.push({ transitionId: trace[k], before, after });
    }
    const ok = this.key(this.placeIds.map((pid) => run.marking[pid] ?? 0)) === this.goalKey();
    return { ok, mismatchAt: ok ? -1 : trace.length, steps };
  }

  /** 展示用：把标记向量转成 “标签=值/容量” 的短串（状态 id 始终用完整向量） */
  describe(marking: number[]): string {
    return this.placeLabels.map((label, i) => `${label}=${marking[i]}/${this.capacities[i]}`).join(' ');
  }
}

/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 搜索                                                                */
/* ------------------------------------------------------------------ */

export interface Witness {
  algorithm: AlgorithmKind;
  shortestLength: number;
  /** 正向执行顺序的变迁序列（验证与播放只用这一份） */
  trace: string[];
  /** 正向侧证据（按正向顺序） */
  forwardEvidence: StepRecord[];
  /** 反向侧证据：按“近目标 → 近初态”存储；正向播放时需翻转 */
  reverseEvidence: StepRecord[];
  /** 相遇标记完整向量 */
  meetingMarking: number[];
  /** 相遇时正向 / 反向距初态、目标各自的层数 */
  forwardDepth: number;
  backwardDepth: number;
}

export interface SearchStats {
  /** 去重前生成的候选标记总数（正反两侧合计） */
  generated: number;
  /** 去重后真正插入访问表的状态数（正 + 反） */
  visited: number;
  /** 靠近目标（反向）插入的状态数 */
  visitedBackward: number;
  /** 因重复被去重丢弃的候选数 */
  duplicates: number;
  /** 真实执行的单变迁发射 / 反边构造测试次数 */
  transitionTests: number;
  /** 反向构造被拒次数（界外/Pre 不足/结果不等） */
  reverseRejections: number;
  /** 反边声称可逆、但正向复算结果与父状态不一致而被拒的次数 */
  desyncRejections: number;
  /** 最优见证序列化后的字节数 */
  witnessBytes: number;
}

export type SearchStatus = 'running' | 'found' | 'exhausted' | 'budget';

export interface FrontierLayer {
  depth: number;
  states: number;
}

export interface SearchOptions {
  algorithm: AlgorithmKind;
  /** 状态上限，超过即转为部分搜索（budget），不谎称不可达 */
  maxStates?: number;
  /** 变迁测试上限 */
  maxTransitionTests?: number;
}

interface ParentLink {
  key: string;
  via: string;
}

interface DistEntry {
  marking: number[];
  depth: number;
  /** 同层全部最短父链（用于枚举多条等长最短路线）；起点为空 */
  parents: ParentLink[];
}

const DEFAULT_MAX_STATES = 200_000;
const DEFAULT_MAX_TESTS = 2_000_000;
const MAX_WITNESSES = 16;

/**
 * 增量式可达搜索。step() 处理一层后返回，供“暂停查看前沿并继续”；
 * 继续时沿用已计工作、访问表与统计，不重置。
 */
export class ReachabilitySearch {
  readonly options: Required<SearchOptions>;
  readonly stats: SearchStats;
  status: SearchStatus = 'running';
  /** 最优长度的全部见证（同长多路线最多保留 MAX_WITNESSES 条） */
  witnesses: Witness[] = [];
  get witness(): Witness | null {
    return this.witnesses[0] ?? null;
  }
  /** 不可达但被预算截断：只能显示已查范围，不能称不可达 */
  partial = false;

  private readonly net: FrozenNet;
  private readonly single: boolean;
  private forward = new Map<string, DistEntry>();
  private backward = new Map<string, DistEntry>();
  private forwardFrontier: string[] = [];
  private backwardFrontier: string[] = [];
  private forwardDepth = 0;
  private backwardDepth = 0;
  private bestLength = Infinity;

  constructor(net: FrozenNet, options: SearchOptions) {
    this.net = net;
    this.single = options.algorithm === 'bfs-forward';
    this.options = {
      algorithm: options.algorithm,
      maxStates: options.maxStates ?? DEFAULT_MAX_STATES,
      maxTransitionTests: options.maxTransitionTests ?? DEFAULT_MAX_TESTS,
    };
    this.stats = { generated: 0, visited: 0, visitedBackward: 0, duplicates: 0, transitionTests: 0, reverseRejections: 0, desyncRejections: 0, witnessBytes: 0 };

    if (net.initialKey() === net.goalKey()) {
      // 初态即目标：最短 0 步，不给凑轨迹的绕圈路线
      this.status = 'found';
      this.bestLength = 0;
      this.witnesses = [emptyWitness(this.options.algorithm, net.initial)];
      this.stats.visited = 1;
      this.stats.generated = 1;
      return;
    }
    this.insert(this.forward, net.initialKey(), net.initial, 0, null);
    this.forwardFrontier = [net.initialKey()];
    if (!this.single) {
      this.insert(this.backward, net.goalKey(), net.goal, 0, null);
      this.backwardFrontier = [net.goalKey()];
    }
  }

  private insert(map: Map<string, DistEntry>, key: string, marking: number[], depth: number, parent: ParentLink | null): void {
    map.set(key, { marking: marking.slice(), depth, parents: parent ? [parent] : [] });
    this.stats.visited += 1;
    this.stats.generated += 1;
    if (map === this.backward) this.stats.visitedBackward += 1;
  }

  /** 当前各侧前沿层（暂停时查看真正访问的层） */
  frontiers(): FrontierLayer[] {
    const out: FrontierLayer[] = [{ depth: this.forwardDepth, states: this.forwardFrontier.length }];
    if (!this.single) out.push({ depth: this.backwardDepth, states: this.backwardFrontier.length });
    return out;
  }

  /** 某侧已访问状态的深度直方图（真实访问层，不是理论容量乘积） */
  depthHistogram(side: 'forward' | 'backward'): FrontierLayer[] {
    const map = side === 'forward' ? this.forward : this.backward;
    const counts = new Map<number, number>();
    for (const e of map.values()) counts.set(e.depth, (counts.get(e.depth) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([depth, states]) => ({ depth, states }));
  }

  /** 当前前沿标记（最多 limit 个），用于“查看前沿” */
  frontierMarkings(side: 'forward' | 'backward', limit = 80): Array<{ depth: number; marking: number[] }> {
    const keys = side === 'forward' ? this.forwardFrontier : this.backwardFrontier;
    const depth = side === 'forward' ? this.forwardDepth : this.backwardDepth;
    const map = side === 'forward' ? this.forward : this.backward;
    return keys.slice(0, limit).map((k) => ({ depth, marking: map.get(k)!.marking }));
  }

  /** 是否两侧都还有可展开的状态 */
  hasWork(): boolean {
    if (this.single) return this.forwardFrontier.length > 0;
    return this.forwardFrontier.length > 0 || this.backwardFrontier.length > 0;
  }

  /** 处理一个受限工作块：展开一层（可指定层数），返回状态 */
  step(layers = 1): SearchStatus {
    for (let n = 0; n < layers && this.status === 'running'; n++) {
      if (!this.advanceOneLayer()) break;
    }
    return this.status;
  }

  runToCompletion(): SearchStatus {
    let guard = 0;
    while (this.status === 'running' && guard < 100_000) {
      this.step();
      guard += 1;
    }
    return this.status;
  }

  private budgeted(): boolean {
    if (this.stats.visited >= this.options.maxStates || this.stats.transitionTests >= this.options.maxTransitionTests) {
      this.status = 'budget';
      this.partial = true;
      return true;
    }
    return false;
  }

  /** 展开一层；返回 false 表示本次无进展（已停止或需要外层重新判定） */
  private advanceOneLayer(): boolean {
    if (this.budgeted()) return false;
    return this.single ? this.singleLayer() : this.bidirectionalLayer();
  }

  /* ---------------- 单向 BFS ---------------- */

  private singleLayer(): boolean {
    if (this.forwardFrontier.length === 0) {
      this.status = 'exhausted';
      return false;
    }
    const frontier = this.forwardFrontier;
    const base = this.forwardDepth;
    const next: string[] = [];
    const goalKey = this.net.goalKey();
    let goalFound = false;
    // 整层扫描完再收尾：同一层内其它状态也插入，才能枚举出多条等长最短路线
    for (const key of frontier) {
      const entry = this.forward.get(key)!;
      for (const t of this.net.transitions) {
        this.stats.transitionTests += 1;
        if (this.budgeted()) return false;
        const res = this.net.fire(entry.marking, t.id);
        if (!res.ok) continue;
        const childKey = this.net.key(res.after);
        const existing = this.forward.get(childKey);
        if (existing) {
          this.stats.generated += 1;
          this.stats.duplicates += 1;
          // 同层另一条父链：记录以便枚举多条等长最短路线
          if (existing.depth === base + 1) existing.parents.push({ key, via: t.id });
          continue;
        }
        this.insert(this.forward, childKey, res.after, base + 1, { key, via: t.id });
        next.push(childKey);
        if (childKey === goalKey) goalFound = true;
      }
    }
    this.forwardFrontier = next;
    this.forwardDepth = base + 1;
    if (goalFound) {
      this.bestLength = base + 1;
      this.finalizeSingle();
      return false;
    }
    if (next.length === 0) {
      this.status = 'exhausted';
      return false;
    }
    return true;
  }

  /** 单向命中：枚举同长度的全部最短路径（沿目标回走，最多 MAX_WITNESSES 条） */
  private finalizeSingle(): void {
    const goalKey = this.net.goalKey();
    const goalEntry = this.forward.get(goalKey)!;
    const traces = enumeratePaths(this.forward, goalKey);
    this.witnesses = traces.slice(0, MAX_WITNESSES).map((tr) => singleWitness(this.options.algorithm, tr, this.net, goalEntry.depth));
    this.stats.witnessBytes = witnessesBytes(this.witnesses);
    this.status = 'found';
  }

  /* ---------------- 双向 BFS ---------------- */

  private bidirectionalLayer(): boolean {
    const fEmpty = this.forwardFrontier.length === 0;
    const bEmpty = this.backwardFrontier.length === 0;
    if (fEmpty && bEmpty) {
      // 两侧都已完整展开，扫描交集以确认最优长度
      this.finalizeBidirectional();
      return false;
    }
    // 已找到且两层和已覆盖完整，最优得证
    if (this.bestLength !== Infinity && this.forwardDepth + this.backwardDepth >= this.bestLength) {
      this.finalizeBidirectional();
      return false;
    }
    const expandForward = fEmpty ? false : bEmpty ? true : this.forwardFrontier.length <= this.backwardFrontier.length;
    if (expandForward) this.expandLayer('forward');
    else this.expandLayer('backward');
    if (this.status !== 'running') return false;
    return true;
  }

  private expandLayer(side: 'forward' | 'backward'): void {
    const own = side === 'forward' ? this.forward : this.backward;
    const other = side === 'forward' ? this.backward : this.forward;
    const frontier = side === 'forward' ? this.forwardFrontier : this.backwardFrontier;
    const base = side === 'forward' ? this.forwardDepth : this.backwardDepth;
    const next: string[] = [];
    for (const key of frontier) {
      const entry = own.get(key)!;
      for (const t of this.net.transitions) {
        this.stats.transitionTests += 1;
        if (this.budgeted()) return;
        let childMarking: number[] | null = null;
        if (side === 'forward') {
          const res = this.net.fire(entry.marking, t.id);
          if (res.ok) childMarking = res.after;
        } else {
          const rev = this.net.reverse(entry.marking, t.id);
          if (rev === null) {
            this.stats.reverseRejections += 1;
          } else {
            const v = this.net.fire(rev, t.id);
            if (!v.ok || this.net.key(v.after) !== this.net.key(entry.marking)) {
              this.stats.desyncRejections += 1; // 声称可逆但正向结果不一致
            } else {
              childMarking = rev;
            }
          }
        }
        if (childMarking === null) continue;
        const childKey = this.net.key(childMarking);
        const existing = own.get(childKey);
        if (existing) {
          this.stats.generated += 1;
          this.stats.duplicates += 1;
          if (existing.depth === base + 1) existing.parents.push({ key, via: t.id });
          continue;
        }
        this.insert(own, childKey, childMarking, base + 1, { key, via: t.id });
        next.push(childKey);
        // 完整标记向量相遇：另一侧访问表必须含同一向量（不是只看哈希碰撞）
        const otherEntry = other.get(childKey);
        if (otherEntry) {
          const candidate = base + 1 + otherEntry.depth;
          if (candidate < this.bestLength) this.bestLength = candidate;
        }
      }
    }
    if (side === 'forward') {
      this.forwardFrontier = next;
      this.forwardDepth = base + 1;
    } else {
      this.backwardFrontier = next;
      this.backwardDepth = base + 1;
    }
  }

  /**
   * 收尾双向：按当前两侧访问表求所有最短相遇状态。
   * fullScan=true 表示两侧已完整展开，直接扫描交集；否则也扫描交集以支持多路线。
   */
  private finalizeBidirectional(): void {
    let best = Infinity;
    for (const [key, f] of this.forward) {
      const b = this.backward.get(key);
      if (b) best = Math.min(best, f.depth + b.depth);
    }
    if (best === Infinity) {
      this.status = 'exhausted';
      this.partial = false;
      return;
    }
    this.bestLength = best;
    const witnesses: Witness[] = [];
    for (const [key, f] of this.forward) {
      const b = this.backward.get(key);
      if (!b || f.depth + b.depth !== best) continue;
      witnesses.push(bidirectionalWitness(this.options.algorithm, this.forward, this.backward, key));
      if (witnesses.length >= MAX_WITNESSES) break;
    }
    this.witnesses = witnesses.length > 0 ? witnesses : [];
    this.stats.witnessBytes = witnessesBytes(this.witnesses);
    this.status = this.witnesses.length > 0 ? 'found' : 'exhausted';
  }
}

/* ---------------- 见证构造 ---------------- */

function emptyWitness(algorithm: AlgorithmKind, marking: number[]): Witness {
  return {
    algorithm,
    shortestLength: 0,
    trace: [],
    forwardEvidence: [],
    reverseEvidence: [],
    meetingMarking: marking.slice(),
    forwardDepth: 0,
    backwardDepth: 0,
  };
}

/** 从终点沿 parent 回走到起点，收集变迁序列（正向顺序） */
function chainTrace(map: Map<string, DistEntry>, key: string): { trace: string[]; evidence: StepRecord[] } {
  const trace: string[] = [];
  const evidence: StepRecord[] = [];
  let cur = map.get(key)!;
  while (cur.parents.length > 0) {
    const link = cur.parents[0];
    const parent = map.get(link.key)!;
    trace.unshift(link.via);
    evidence.unshift({ transitionId: link.via, before: parent.marking.slice(), after: cur.marking.slice() });
    cur = parent;
  }
  return { trace, evidence };
}

/** 枚举同一终点的全部最短父链（不同最后一步），最多 limit 条 */
function enumeratePaths(map: Map<string, DistEntry>, targetKey: string, limit = MAX_WITNESSES): string[][] {
  const out: string[][] = [];
  const queue: Array<{ key: string; trail: string[] }> = [{ key: targetKey, trail: [] }];
  while (queue.length > 0 && out.length < limit) {
    const { key, trail } = queue.shift()!;
    const entry = map.get(key)!;
    if (entry.parents.length === 0) {
      out.push([...trail].reverse());
      continue;
    }
    for (const link of entry.parents) {
      const parent = map.get(link.key)!;
      if (entry.depth - 1 !== parent.depth) continue; // 只沿最短父边
      queue.push({ key: link.key, trail: [...trail, link.via] });
    }
  }
  return out;
}

function singleWitness(algorithm: AlgorithmKind, trace: string[], net: FrozenNet, length: number): Witness {
  // 用冻结网自执行一遍来生成证据（与搜索内部一致）
  const replay = net.replay(trace);
  return {
    algorithm,
    shortestLength: length,
    trace,
    forwardEvidence: replay.steps,
    reverseEvidence: [],
    meetingMarking: net.goal.slice(),
    forwardDepth: length,
    backwardDepth: 0,
  };
}

function bidirectionalWitness(
  algorithm: AlgorithmKind,
  forward: Map<string, DistEntry>,
  backward: Map<string, DistEntry>,
  meetingKey: string,
): Witness {
  const f = chainTrace(forward, meetingKey); // 正向顺序
  // 反向：从相遇沿 parent 走向目标，得到正向执行顺序的尾巴
  const backwardForwardOrder: StepRecord[] = [];
  let bcur = backward.get(meetingKey)!;
  while (bcur.parents.length > 0) {
    const link = bcur.parents[0];
    const parent = backward.get(link.key)!;
    // fire(t, bcur.marking) = parent.marking，故正向一步 before=bcur, after=parent
    backwardForwardOrder.push({ transitionId: link.via, before: bcur.marking.slice(), after: parent.marking.slice() });
    bcur = parent;
  }
  // backwardForwardOrder 已是正向执行顺序（相遇→目标），用于拼轨迹
  const backwardTrace = backwardForwardOrder.map((e) => e.transitionId);
  const trace = [...f.trace, ...backwardTrace];
  // 反向证据按要求存“近目标 → 近初态”顺序，播放/拼接时翻回正向顺序
  const reverseEvidence = [...backwardForwardOrder].reverse();
  const meeting = forward.get(meetingKey)!;
  return {
    algorithm,
    shortestLength: trace.length,
    trace,
    forwardEvidence: f.evidence,
    reverseEvidence,
    meetingMarking: meeting.marking.slice(),
    forwardDepth: meeting.depth,
    backwardDepth: backward.get(meetingKey)!.depth,
  };
}

function witnessesBytes(list: Witness[]): number {
  if (list.length === 0) return 0;
  return byteLength(JSON.stringify(list));
}

function byteLength(text: string): number {
  let bytes = 0;
  for (const ch of text) bytes += ch.charCodeAt(0) > 127 ? 2 : 1;
  return bytes;
}

export function describeStatus(s: SearchStatus): string {
  switch (s) {
    case 'running':
      return '搜索中';
    case 'found':
      return '找到最短路线';
    case 'exhausted':
      return '已完整覆盖相关有限状态：不可达';
    case 'budget':
      return '预算耗尽：仅显示已查范围（不能称不可达）';
    default:
      return s;
  }
}
