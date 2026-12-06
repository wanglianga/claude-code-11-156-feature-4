import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import App from '../App';

describe('App 渲染冒烟（node 环境 SSR，不触发 effect/IndexedDB）', () => {
  it('默认示例可完整渲染出标题、画布、并发步面板与基准入口', () => {
    const html = renderToString(<App />);
    expect(html).toContain('加权标记网实验室');
    expect(html).toContain('并发步');
    expect(html).toContain('满容交换');
    expect(html).toContain('net-canvas');
    // 默认网两条变迁都应渲染
    expect(html).toContain('T1 P1→P2');
    expect(html).toContain('T2 P2→P1');
    // 三个页签都在
    expect(html).toContain('可达查询');
    expect(html).toContain('执行器基准');
  });
});
