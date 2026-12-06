import { useMemo, useState } from 'react';
import { FrontierLayer, MAX_CAPACITY, MAX_PLACES, Witness, describeStatus } from '../core/reachability';
import { ReachApi } from './useReach';
import { LabApi } from './useLab';

/**
 * 可达查询面板：目标编辑 + 单向/双向搜索 + 暂停查看前沿 + 相遇证据 + 独立逐步验证。
 * 只读取已提交定义与目标，查询开始后所有工作在冻结网快照上进行。
 */
export function ReachPanel({ lab, reach, sourceDirty }: { lab: LabApi; reach: ReachApi; sourceDirty: boolean }) {
  const { places, goal, validation, algorithm, run, activeWitnesses, verification } = reach;
  const dirty = sourceDirty;
  const statusText = run ? describeStatus(run.status) : '尚未开始';

  // 每次渲染读取搜索对象的实时状态（按钮推进后由 setState 触发重渲染）
  const forwardHist: FrontierLayer[] = run ? run.search.depthHistogram('forward') : [];
  const backwardHist: FrontierLayer[] = run && run.algorithm === 'bidirectional' ? run.search.depthHistogram('backward') : [];
  const forwardFrontier = run ? run.search.frontierMarkings('forward', 80) : [];
  const backwardFrontier = run && run.algorithm === 'bidirectional' ? run.search.frontierMarkings('backward', 80) : [];

  return (
    <div className="reach-grid">
      <div className="reach-left">
        <section className="panel">
          <h3>精确目标可达查询</h3>
          <p className="muted small">
            范围：至多 {MAX_PLACES} 库所、容量各 ≤ {MAX_CAPACITY} 的基础普通网。每步只发一个变迁一次，
            不使用并发步缩短步数；自环记为 1 步但相同标记去重。图坐标与轨迹文字不算状态。
          </p>
          <p className="muted small">
            当前源网：<b>{lab.committed.name}</b> · {places.length} 库所 · {validation.transitionCount} 变迁 ·
            理论状态上限 Πcap={validation.capacityProduct}（<b>提示值，不是已搜数量</b>）
          </p>

          <label className="field">
            算法
            <select value={algorithm} onChange={(e) => reach.setAlgorithm(e.target.value as typeof algorithm)}>
              <option value="bidirectional">双向广搜（正反两侧前沿 + 相遇）</option>
              <option value="bfs-forward">单向广搜（只保正向来源）</option>
            </select>
          </label>

          <h4>目标标记（完整）</h4>
          {places.length === 0 && <p className="muted small">当前网没有库所。</p>}
          <div className="goal-list">
            {places.map((p) => (
              <div key={p.id} className="step-row">
                <span className="step-name" title={p.id}>{p.label}</span>
                <span className="small muted">0..{p.capacity}</span>
                <input
                  type="number"
                  min={0}
                  max={p.capacity}
                  step={1}
                  value={goal.values[p.id] ?? ''}
                  placeholder="未填=0"
                  onChange={(e) => reach.setGoalValue(p.id, e.target.value)}
                />
              </div>
            ))}
          </div>
          <div className="btn-row">
            <button className="btn small" onClick={reach.loadGoalFromDefinitions}>用当前初态作目标</button>
            <button className="btn small" onClick={() => places.forEach((p) => reach.setGoalValue(p.id, '0'))}>全部归零</button>
          </div>

          {validation.errors.length > 0 && (
            <div className="failure-box">
              <b>目标或范围有误，不能开始查询：</b>
              <ul className="small">{validation.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
            </div>
          )}
          {validation.errors.length === 0 && validation.warnings.length > 0 && (
            <div className="precheck ok-box">
              <div className="small"><b>提示：</b>{validation.warnings.join('；')}</div>
            </div>
          )}

          <div className="btn-row">
            <button className="btn primary" disabled={!validation.ok} onClick={() => reach.startQuery()}>
              {run ? '按当前目标重新开始（换目标）' : '开始查询'}
            </button>
            {run && <button className="btn" onClick={reach.clearRun}>丢弃当前查询</button>}
          </div>
        </section>

        {run && (
          <section className="panel">
            <h3>搜索控制与统计</h3>
            <div className={`stat-box ${run.status === 'found' ? 'ok-box' : run.status === 'exhausted' ? 'bad-box' : ''}`}>
              <div><b>{statusText}</b></div>
              <div className="small muted">
                冻结网：{run.sourceName}（{new Date(run.frozenAt).toLocaleTimeString()}）· 算法{' '}
                {run.algorithm === 'bidirectional' ? '双向' : '单向'}
              </div>
              {run.search.partial && <div className="warn small">部分搜索：只显示已查范围，不构成“不可达”结论。</div>}
              {sourceDirty && (
                <div className="warn small">
                  源网在查询开始后被编辑；本查询仍在冻结网快照上回放，但<b>不会把旧路线接到当前不同容量的运行</b>。
                </div>
              )}
            </div>

            <div className="btn-row">
              <button className="btn" disabled={run.status !== 'running'} onClick={() => reach.advance(1)}>继续 1 层</button>
              <button className="btn" disabled={run.status !== 'running'} onClick={() => reach.advance(50)}>继续 50 层</button>
              <button className="btn primary" disabled={run.status !== 'running'} onClick={reach.finish}>跑到结束</button>
            </div>

            <h4>真实访问的层直方图（不是理论容量乘积）</h4>
            <div className="layer-cols">
              <LayerTable title="正向（距初态）" rows={forwardHist} />
              {run.algorithm === 'bidirectional' && <LayerTable title="反向（距目标）" rows={backwardHist} />}
            </div>

            <h4>工作统计</h4>
            <table className="bench-table">
              <thead><tr><th>指标</th><th>值</th></tr></thead>
              <tbody>
                <tr><td className="stat-label">去重前生成候选</td><td>{run.search.stats.generated}</td></tr>
                <tr><td>去重后访问状态（正+反）</td><td>{run.search.stats.visited}</td></tr>
                <tr><td>其中反向访问</td><td>{run.search.stats.visitedBackward}</td></tr>
                <tr><td>去重丢弃</td><td>{run.search.stats.duplicates}</td></tr>
                <tr><td>变迁 / 反边测试次数</td><td>{run.search.stats.transitionTests}</td></tr>
                <tr><td>反边构造被拒</td><td>{run.search.stats.reverseRejections}</td></tr>
                <tr><td>正向复算不一致被拒</td><td>{run.search.stats.desyncRejections}</td></tr>
                <tr><td>见证字节</td><td>{run.search.stats.witnessBytes}</td></tr>
              </tbody>
            </table>
          </section>
        )}
      </div>

      <div className="reach-right">
        {run && (
          <FrontierPanel
            run={run}
            forwardFrontier={forwardFrontier}
            backwardFrontier={backwardFrontier}
          />
        )}
        {run && activeWitnesses.length > 0 && <WitnessPanel reach={reach} />}
        {run && verification && <VerificationPanel verification={verification} net={run.net} />}
        {!run && (
          <section className="panel">
            <h3>怎么用</h3>
            <ul className="hint-list small">
              <li>先为每个库所填完整目标标记（未填按 0，会提示）。</li>
              <li>选算法后点“开始查询”。双向会同时维护正向与反向两张表。</li>
              <li>用“继续 1 层 / 跑到结束”推进；暂停时这里显示两侧真正访问的层与前沿标记。</li>
              <li>找到后点任意一条见证“独立逐步验证”，从初态逐发并核每步 Pre 与容量。</li>
            </ul>
            {dirty && <p className="warn small">注意：画布草稿已改动但尚未发布，查询用的是已提交定义。</p>}
          </section>
        )}
      </div>
    </div>
  );
}

function LayerTable({ title, rows }: { title: string; rows: FrontierLayer[] }) {
  return (
    <div className="layer-table">
      <div className="small"><b>{title}</b></div>
      {rows.length === 0 ? (
        <p className="muted small">尚未访问。</p>
      ) : (
        <table className="bench-table">
          <thead><tr><th>深度</th><th>状态数</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.depth}><td>{r.depth}</td><td>{r.states}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** 前沿与相遇证据展示 */
function FrontierPanel({
  run,
  forwardFrontier,
  backwardFrontier,
}: {
  run: NonNullable<ReachApi['run']>;
  forwardFrontier: Array<{ depth: number; marking: number[] }>;
  backwardFrontier: Array<{ depth: number; marking: number[] }>;
}) {
  const isBi = run.algorithm === 'bidirectional';
  const fDepth = run.search.frontiers()[0]?.depth ?? 0;
  const bDepth = run.search.frontiers()[1]?.depth ?? 0;
  return (
    <section className="panel">
      <h3>前沿 / 相遇证据</h3>
      <p className="muted small">当前两侧前沿（最多各 80 个），用完整标记向量描述；“相遇”只认两表都含同一完整向量，不是哈希碰撞。</p>
      <div className="layer-cols">
        <div>
          <div className="small"><b>正向前沿</b>（深度 {fDepth}，共 {forwardFrontier.length} 个）</div>
          <ul className="marking-list small">
            {forwardFrontier.map((s, i) => <li key={i}>{run.net.describe(s.marking)}</li>)}
          </ul>
        </div>
        {isBi && (
          <div>
            <div className="small"><b>反向前沿</b>（深度 {bDepth}，共 {backwardFrontier.length} 个）</div>
            <ul className="marking-list small">
              {backwardFrontier.map((s, i) => <li key={i}>{run.net.describe(s.marking)}</li>)}
            </ul>
          </div>
        )}
      </div>
      {(run.status === 'exhausted' || run.status === 'budget') && (
        <p className="small">
          结论：{run.status === 'exhausted' ? '完整覆盖相关有限状态，目标不可达。' : '仅显示已查范围，不能称不可达。'}
        </p>
      )}
      {run.search.witness && run.search.witness.reverseEvidence.length > 0 && (
        <p className="muted small">
          反向证据按“近目标 → 近初态”保存；点见证里的“独立逐步验证”会翻回正向执行顺序并从初态逐步执行。
        </p>
      )}
    </section>
  );
}

/** 多条最短路线列表 + 正反证据展开 + 独立验证按钮 */
function WitnessPanel({ reach }: { reach: ReachApi }) {
  const run = reach.run!;
  const ws = reach.activeWitnesses;
  const best = ws[0].shortestLength;
  const [openEvidence, setOpenEvidence] = useState<number | null>(0);
  return (
    <section className="panel">
      <h3>最短路线（{ws.length} 条，长度 {best} 步）</h3>
      {run.algorithm === 'bidirectional' && (
        <p className="muted small">
          双向：正向 {ws[0].forwardDepth} 层 + 反向 {ws[0].backwardDepth} 层在完整标记处相遇；见证已翻成正向执行顺序。
        </p>
      )}
      {ws.map((w, idx) => (
        <div key={idx} className="witness-card">
          <div className="small">
            <b>#{idx + 1}</b> 变迁序列：{' '}
            {w.trace.length === 0
              ? '（初态即目标，0 步）'
              : w.trace.map((t) => run.net.transitions.find((x) => x.id === t)?.label ?? t).join(' → ')}
          </div>
          <div className="small muted">
            相遇标记：{run.net.describe(w.meetingMarking)} · 目标：{run.net.describe(run.net.goal)}
          </div>
          <CrossCheckLine net={run.net} trace={w.trace} />
          <div className="btn-row">
            <button className="btn small primary" onClick={() => reach.verifyWitness(w)}>
              独立逐步验证此路线
            </button>
            {(w.forwardEvidence.length > 0 || w.reverseEvidence.length > 0) && (
              <button className="btn small" onClick={() => setOpenEvidence(openEvidence === idx ? null : idx)}>
                {openEvidence === idx ? '收起相遇证据' : '查看正反证据'}
              </button>
            )}
          </div>
          {openEvidence === idx && <EvidenceView witness={w} net={run.net} />}
        </div>
      ))}
      <p className="muted small">验证使用冻结网独立实现，从初态逐发、核每步 Pre 与容量；不加载终态截图。</p>
    </section>
  );
}

/** 用户的“相遇状态”正反证据：正向按执行顺序，反向按近目标→近初态存储并标注需翻转 */
function EvidenceView({ witness, net }: { witness: Witness; net: import('../core/reachability').FrozenNet }) {
  return (
    <div className="evidence-box small">
      <div><b>相遇标记（完整向量）</b>：{net.describe(witness.meetingMarking)}</div>
      <div className="muted">
        正向 {witness.forwardDepth} 层（距初态） · 反向 {witness.backwardDepth} 层（距目标）
      </div>
      {witness.forwardEvidence.length > 0 && (
        <>
          <div className="evidence-title">正向证据（从初态执行顺序）</div>
          <ol className="verify-list">
            {witness.forwardEvidence.map((e, i) => (
              <li key={`f${i}`}>
                <div><b>#{i + 1}</b> {net.transitions.find((t) => t.id === e.transitionId)?.label ?? e.transitionId}</div>
                <div className="muted">{net.describe(e.before)} → {net.describe(e.after)}</div>
              </li>
            ))}
          </ol>
        </>
      )}
      {witness.reverseEvidence.length > 0 && (
        <>
          <div className="evidence-title">
            反向证据（存储顺序：近目标 → 近初态；播放时须翻回正向顺序）
          </div>
          <ol className="verify-list">
            {witness.reverseEvidence.map((e, i) => (
              <li key={`r${i}`}>
                <div><b>反#{i + 1}</b> {net.transitions.find((t) => t.id === e.transitionId)?.label ?? e.transitionId}</div>
                <div className="muted">{net.describe(e.before)} → {net.describe(e.after)}（→ 更近目标）</div>
              </li>
            ))}
          </ol>
        </>
      )}
      {witness.reverseEvidence.length === 0 && <div className="muted">单向搜索：反向证据为空。</div>}
    </div>
  );
}

/** 用主执行核心 NetEngine 对同一冻结定义独立复算这条路线，与冻结网实现交叉核对 */
function CrossCheckLine({ net, trace }: { net: import('../core/reachability').FrozenNet; trace: string[] }) {
  const cross = useMemo(() => net.crossCheck(trace), [net, trace]);
  return (
    <div className={`small ${cross.ok ? 'ok-text' : 'bad-text'}`}>
      主核心 NetEngine 逐步复算：{cross.ok ? '一致，并到达目标' : `第 ${cross.mismatchAt + 1} 步不一致或未达目标`}
    </div>
  );
}

/** 独立逐步验证结果：每步前后标记 + Pre/容量核对 */
function VerificationPanel({
  verification,
  net,
}: {
  verification: NonNullable<ReachApi['verification']>;
  net: import('../core/reachability').FrozenNet;
}) {
  return (
    <section className="panel">
      <h3>逐步验证（路线 #{verification.traceIndex + 1}）</h3>
      <div className={`stat-box ${verification.ok ? 'ok-box' : 'bad-box'}`}>
        {verification.ok ? '✓ 从初态逐步执行成功，核 Pre 与容量后到达目标。' : `✗ 验证失败：${verification.reason}`}
      </div>
      <div className="small muted">起点：{net.describe(net.initial)}</div>
      <div className="small muted">目标：{net.describe(net.goal)}</div>
      {verification.steps.length === 0 && verification.ok && (
        <p className="muted small">0 步：初态本身就等于目标，无需绕圈。</p>
      )}
      <ol className="verify-list small">
        {verification.steps.map((s, i) => (
          <li key={i}>
            <div><b>#{i + 1}</b> {s.transitionLabel}</div>
            <div className="muted">{net.describe(s.before)} → {net.describe(s.after)}</div>
            <div className="muted">{s.checks}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}
