import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildKeyboardDialogStyle,
  calculateKeyboardOffset,
  calculateKeyboardViewportLayout,
} from './dialog.js';
import { shouldIgnoreOutsideInteraction } from './overlay-utils.js';

describe('dialog mobile keyboard adaptation', () => {
  it('returns 0 when window or visualViewport is missing', () => {
    expect(calculateKeyboardOffset(undefined)).toBe(0);
    expect(
      calculateKeyboardOffset({
        innerWidth: 390,
        innerHeight: 844,
        visualViewport: null,
      }),
    ).toBe(0);
  });

  it('returns 0 on desktop viewports (>= 768px) regardless of viewport height changes', () => {
    expect(
      calculateKeyboardOffset({
        innerWidth: 1024,
        innerHeight: 800,
        visualViewport: { height: 400 },
      }),
    ).toBe(0);
    expect(
      calculateKeyboardOffset({
        innerWidth: 768,
        innerHeight: 1024,
        visualViewport: { height: 600 },
      }),
    ).toBe(0);
  });

  it('returns 0 on mobile when height diff is within 100px threshold (normal browser bar)', () => {
    expect(
      calculateKeyboardOffset({
        innerWidth: 390,
        innerHeight: 844,
        visualViewport: { height: 800 }, // diff = 44px
      }),
    ).toBe(0);
  });

  it('calculates keyboard offset (keyboardHeight / 2) when virtual keyboard pops up on mobile', () => {
    // 手机端：全屏 844px，软键盘占 420px，剩余 424px
    // 向上偏移量等于键盘高度的一半：(844 - 424) / 2 = 210px
    expect(
      calculateKeyboardOffset({
        innerWidth: 390,
        innerHeight: 844,
        visualViewport: { height: 424 },
      }),
    ).toBe(210);

    // 更小屏幕：iPhone SE 667px，键盘占 300px，剩余 367px -> offset = 150px
    expect(
      calculateKeyboardOffset({
        innerWidth: 375,
        innerHeight: 667,
        visualViewport: { height: 367 },
      }),
    ).toBe(150);
  });

  it('accounts for offsetTop, ignores pinch-zoom, and clamps maxHeight', () => {
    expect(
      calculateKeyboardViewportLayout({
        innerWidth: 390,
        innerHeight: 844,
        visualViewport: { height: 424, offsetTop: 40, scale: 1 },
      }),
    ).toEqual({ offsetY: 170, maxHeight: 400 });

    expect(
      calculateKeyboardViewportLayout({
        innerWidth: 390,
        innerHeight: 844,
        visualViewport: { height: 424, offsetTop: 0, scale: 1.5 },
      }),
    ).toEqual({ offsetY: 0, maxHeight: null });
  });

  it('uses standalone CSS translate (not transform) to avoid doubling Tailwind v4 translate', () => {
    const style = buildKeyboardDialogStyle({ offsetY: 210, maxHeight: 400 });
    expect(style).toEqual({
      translate: '-50% calc(-50% - 210px)',
      maxHeight: '400px',
    });
    expect(style).not.toHaveProperty('transform');
    expect(buildKeyboardDialogStyle({ offsetY: 0, maxHeight: null })).toBeUndefined();
  });
});

describe('shouldIgnoreOutsideInteraction', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  class MockElement {
    constructor(
      private readonly matchedSelectors: string[] = [],
      private readonly contained: EventTarget[] = [],
    ) {}
    closest(selector: string): MockElement | null {
      return this.matchedSelectors.some((item) => selector.includes(item))
        ? this
        : null;
    }
    contains(node: EventTarget): boolean {
      return this.contained.includes(node);
    }
  }

  it('ignores interactions inside exempt portaled overlays outside currentTarget', () => {
    vi.stubGlobal('Element', MockElement);
    const selectItem = new MockElement(['[data-slot="select-content"]']);
    const dialogEl = new MockElement([], []);

    expect(
      shouldIgnoreOutsideInteraction(
        {
          target: selectItem as unknown as EventTarget,
          currentTarget: dialogEl as unknown as EventTarget,
        },
        '[data-slot="select-content"], [role="listbox"]',
      ),
    ).toBe(true);
  });

  it('does not ignore interactions inside currentTarget or non-exempt elements', () => {
    vi.stubGlobal('Element', MockElement);
    const innerSelectItem = new MockElement(['[data-slot="select-content"]']);
    const dialogEl = new MockElement([], [innerSelectItem as unknown as EventTarget]);
    const outsideBackdrop = new MockElement([], []);

    expect(
      shouldIgnoreOutsideInteraction(
        {
          target: innerSelectItem as unknown as EventTarget,
          currentTarget: dialogEl as unknown as EventTarget,
        },
        '[data-slot="select-content"], [role="listbox"]',
      ),
    ).toBe(false);
    expect(
      shouldIgnoreOutsideInteraction(
        {
          target: outsideBackdrop as unknown as EventTarget,
          currentTarget: dialogEl as unknown as EventTarget,
        },
        '[data-slot="select-content"], [role="listbox"]',
      ),
    ).toBe(false);
    expect(
      shouldIgnoreOutsideInteraction(
        {
          target: null,
          currentTarget: dialogEl as unknown as EventTarget,
        },
        '[data-slot="select-content"], [role="listbox"]',
      ),
    ).toBe(false);
  });
});
