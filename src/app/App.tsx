import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas } from './Canvas';
import { Inspector } from './Inspector';
import { StepPanel } from './StepPanel';
import { HistoryPanel } from './HistoryPanel';
import { BenchmarkPanel } from './BenchmarkPanel';
import { ReachPanel } from './ReachPanel';
import { useLab } from './useLab';
import { useReach } from './useReach';
import { EXAMPLES, REACH_EXAMPLES } from '../core/examples';

export default function App() {
  const lab = useLab();
  const [connectMode, setConnectMode] = useState(false);
  const [publishMsg, setPublishMsg] = useState<string[] | null>(null);
  const [tab, setTab] = useState<'run' | 'reach' | 'bench'>('run');

  // 可达查询用已提交定义；源定义或容量变化后查询仍冻结在快照，但界面会提示
  const committedRef = useRef(lab.committed);
  committedRef.current = lab.committed;
  const reach = useReach(() => committedRef.current);
  // 冻结快照与当前已提交定义不同 → 源网已变化；旧路线仍只在快照上回放
  const reachSourceDirty = reach.run
    ? JSON.stringify(reach.run.net.snapshot.def) !== JSON.stringify(lab.committed)
    : false;

  const enabledIds = useMemo(() => {
    const set = new Set<string>();
    for (const n of lab.committed.nodes) {
      if (n.kind === 'transition' && lab.engine.checkTransition(lab.run.marking, n.id).ok) set.add(n.id);
    }
    return set;
  }, [lab.committed, lab.engine, lab.run.marking]);

  const committedIds = useMemo(() => new Set(lab.committed.nodes.map((n) => n.id)), [lab.committed]);
  const touchedIds = useMemo(() => new Set(lab.lastTouched), [lab.lastTouched]);
  const selectedId = lab.selection?.id ?? null;

  const dirty = useMemo(() => JSON.stringify(lab.draft) !== JSON.stringify(lab.committed), [lab.draft, lab.committed]);

  // Delete / Backspace 删除被选节点（输入框聚焦时不触发）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && lab.selection) {
        e.preventDefault();
        lab.deleteSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lab.selection, lab.deleteSelection]);

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>加权标记网实验室</h1>
          <span className="subtitle">整数执行核心 · 原子并发步 · IndexedDB 实验存储（虚构资源规则，无真实业务语义）</span>
        </div>
        <div className="topbar-right">
          <span className={`save-state save-${lab.saveState}`}>
            {lab.loaded ? ({ idle: '待保存', saving: '保存中…', saved: '已存入 IndexedDB', error: '保存失败' }[lab.saveState]) : '加载中…'}
          </span>
          <button className="btn danger small" onClick={() => { if (confirm('清空本地存储并载入默认示例？')) lab.clearStorage(); }}>
            清空本地数据
          </button>
        </div>
      </header>

      <div className="toolbar">
        <span className="tool-group">
          示例：
          {EXAMPLES.map((ex) => (
            <button key={ex.key} className="btn small" onClick={() => { lab.loadExample(ex.build()); setConnectMode(false); }}>{ex.title}</button>
          ))}
        </span>
        <span className="tool-group">
          <button className="btn small" onClick={() => lab.addNode('place', 200 + Math.round(Math.random() * 600), 160 + Math.round(Math.random() * 360))}>+ 库所</button>
          <button className="btn small" onClick={() => lab.addNode('transition', 200 + Math.round(Math.random() * 600), 160 + Math.round(Math.random() * 360))}>+ 变迁</button>
          <button className={`btn small ${connectMode ? 'primary' : ''}`} onClick={() => setConnectMode((v) => !v)}>
            {connectMode ? '退出连线' : '连线模式'}
          </button>
          <button className="btn small danger" disabled={!lab.selection} onClick={lab.deleteSelection}>删除所选（级联弧）</button>
        </span>
        <span className="tool-group">
          <button
            className="btn primary"
            onClick={() => {
              const r = lab.publishDraft();
              if (!r.ok) setPublishMsg(r.problems);
              else setPublishMsg(null);
            }}
          >
            发布为新实验{dirty ? '（草稿有改动）' : ''}
          </button>
        </span>
      </div>

      {publishMsg && (
        <div className="failure-box">
          <b>无法发布，请修正整数约束：</b>
          <ul className="small">{publishMsg.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </div>
      )}

      <div className="tabs">
        <button className={`tab ${tab === 'run' ? 'active' : ''}`} onClick={() => setTab('run')}>运行台</button>
        <button className={`tab ${tab === 'reach' ? 'active' : ''}`} onClick={() => setTab('reach')}>可达查询</button>
        <button className={`tab ${tab === 'bench' ? 'active' : ''}`} onClick={() => setTab('bench')}>执行器基准</button>
      </div>

      {tab === 'run' ? (
        <div className="main-grid">
          <div className="canvas-area">
            <Canvas
              def={lab.draft}
              marking={lab.run.marking}
              committedIds={committedIds}
              enabledIds={enabledIds}
              selectedId={selectedId}
              touchedIds={touchedIds}
              connectMode={connectMode}
              onSelect={lab.setSelection}
              onMove={lab.moveNode}
              onConnect={lab.addArc}
              onAddNode={lab.addNode}
            />
          </div>
          <aside className="side">
            <Inspector lab={lab} />
            <StepPanel lab={lab} />
            <HistoryPanel lab={lab} />
          </aside>
        </div>
      ) : tab === 'reach' ? (
        <div className="reach-area">
          <div className="toolbar">
            <span className="tool-group">
              可达示例：
              {REACH_EXAMPLES.map((ex) => (
                <button key={ex.key} className="btn small" onClick={() => { lab.loadExample(ex.build()); setConnectMode(false); }}>
                  {ex.title}
                </button>
              ))}
            </span>
            <span className="muted small">载入后在其上设置完整目标，再切回本页开始查询。</span>
          </div>
          <ReachPanel lab={lab} reach={reach} sourceDirty={reachSourceDirty} />
        </div>
      ) : (
        <div className="bench-area">
          <BenchmarkPanel />
        </div>
      )}
    </div>
  );
}
