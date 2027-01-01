// ui/kit/VirtualList.tsx — 虚拟列表（长列表：聊天消息/会话列表/笔记/图库；L1/L2 基础件）。
// 实现说明（W7-A）：自实现固定行高窗口化（scrollTop → 渲染区间 + 上下占位），不依赖 react-virtuoso：
//   实测 react-virtuoso 依赖 ResizeObserver/布局，在 jsdom（面板单测环境）零行渲染，会让所有用到长列表的面板测试
//   拿不到任何列表项；自实现版在同样输入下渲染区间完全确定，真窗口（有 ResizeObserver 时按实测可视高）与测试一致。
// 契约：items + renderItem；空列表渲染 empty 占位；容器高度可传 number（px）或 CSS 长度（缺省 100%）。
// 固定行高 = estimateHeight（行内容超出时由调用方给足估算值）；上下各多渲染 overscan 行缓冲。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import clsx from "clsx";
import css from "./kit.module.css";

export interface VirtualListProps<T> {
  items: readonly T[];
  renderItem: (item: T, index: number) => ReactNode;
  itemKey?: (item: T, index: number) => string | number;
  /** 固定行高（px）；缺省 48。 */
  estimateHeight?: number;
  /** 容器高度：number = px；string = CSS 长度；缺省 "100%"。 */
  height?: number | string;
  /** 上下缓冲行数（缺省 6）。 */
  overscan?: number;
  /** 容器高度无法测量时（如 jsdom）的视口高度假设（px，缺省 480）。 */
  fallbackViewportHeight?: number;
  /** 空列表时渲染。 */
  empty?: ReactNode;
  className?: string;
  testId?: string;
  ariaLabel?: string;
}

const DEFAULT_HEIGHT = 48;
const DEFAULT_VIEWPORT = 480;
const DEFAULT_OVERSCAN = 6;

export interface VirtualWindow {
  start: number;
  end: number;
  topSpacer: number;
  bottomSpacer: number;
}

/** 纯函数：由滚动位置/视口高/行高/总行数算出可见窗口（闭区间 [start, end) 与上下占位高度）。 */
export function computeVirtualWindow(input: {
  count: number;
  itemHeight: number;
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
}): VirtualWindow {
  const { count, scrollTop, viewportHeight } = input;
  const itemHeight = input.itemHeight > 0 ? input.itemHeight : DEFAULT_HEIGHT;
  const overscan = Math.max(0, input.overscan ?? DEFAULT_OVERSCAN);
  if (count <= 0) return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0 };
  const total = count * itemHeight;
  const top = Math.max(0, Math.min(scrollTop, Math.max(0, total - viewportHeight)));
  const firstVisible = Math.floor(top / itemHeight);
  const lastVisible = Math.ceil((top + viewportHeight) / itemHeight);
  const start = Math.max(0, Math.min(count, firstVisible - overscan));
  const end = Math.max(start, Math.min(count, lastVisible + overscan));
  return {
    start,
    end,
    topSpacer: start * itemHeight,
    bottomSpacer: Math.max(0, (count - end) * itemHeight),
  };
}

export function VirtualList<T>(props: VirtualListProps<T>): ReactNode {
  const {
    items,
    renderItem,
    itemKey,
    estimateHeight = DEFAULT_HEIGHT,
    height = "100%",
    overscan = DEFAULT_OVERSCAN,
    fallbackViewportHeight = DEFAULT_VIEWPORT,
    empty,
    className,
    testId,
    ariaLabel,
  } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState<number>(() =>
    typeof height === "number" ? height : fallbackViewportHeight
  );

  const measure = useCallback((): void => {
    const el = containerRef.current;
    if (el === null) return;
    if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
  }, []);

  useEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const el = containerRef.current;
    if (el === null) return;
    let observer: ResizeObserver | null = null;
    try {
      observer = new ResizeObserver(() => {
        measure();
      });
      observer.observe(el);
    } catch {
      observer = null;
    }
    return () => {
      observer?.disconnect();
    };
  }, [measure]);

  const itemHeight = estimateHeight > 0 ? estimateHeight : DEFAULT_HEIGHT;
  const win = useMemo(
    () =>
      computeVirtualWindow({
        count: items.length,
        itemHeight,
        scrollTop,
        viewportHeight,
        overscan,
      }),
    [items.length, itemHeight, scrollTop, viewportHeight, overscan]
  );

  const style: CSSProperties = { height };
  if (items.length === 0) {
    return (
      <div
        className={clsx(css.virtualList, className)}
        style={style}
        data-testid={testId ?? "virtual-list"}
      >
        <div className={css.virtualEmpty} data-testid="virtual-list-empty">
          {empty ?? null}
        </div>
      </div>
    );
  }

  const visible: { item: T; index: number }[] = [];
  for (let index = win.start; index < win.end; index += 1) {
    const item = items[index];
    if (item !== undefined) visible.push({ item, index });
  }

  return (
    <div
      ref={containerRef}
      className={clsx(css.virtualList, className)}
      style={style}
      data-testid={testId ?? "virtual-list"}
      data-count={items.length}
      data-visible-start={win.start}
      data-visible-end={win.end}
      role="list"
      aria-label={ariaLabel}
      tabIndex={0}
      onScroll={(event) => {
        setScrollTop(event.currentTarget.scrollTop);
      }}
    >
      {win.topSpacer > 0 && (
        <div
          aria-hidden="true"
          style={{ height: win.topSpacer }}
          data-testid="virtual-spacer-top"
        />
      )}
      {visible.map(({ item, index }) => (
        <div
          key={itemKey === undefined ? index : itemKey(item, index)}
          className={css.virtualRow}
          data-index={index}
          data-testid={`virtual-row-${index}`}
          role="listitem"
          aria-setsize={items.length}
          aria-posinset={index + 1}
          style={{ minHeight: itemHeight }}
        >
          {renderItem(item, index)}
        </div>
      ))}
      {win.bottomSpacer > 0 && (
        <div
          aria-hidden="true"
          style={{ height: win.bottomSpacer }}
          data-testid="virtual-spacer-bottom"
        />
      )}
    </div>
  );
}
