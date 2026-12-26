import { describe, expect, it } from 'bun:test';
import {
  computeMultiSelectDropdownPosition,
  DROPDOWN_GAP,
  estimateDropdownHeight,
  MAX_DROPDOWN_HEIGHT,
  VIEWPORT_MARGIN,
} from './multi-select.utils';

describe('computeMultiSelectDropdownPosition', () => {
  const viewport = { width: 1280, height: 900 };
  const modalBodyBounds = { top: 120, bottom: 760 };

  it('opens upward when the trigger is near the bottom of a scrollable modal body', () => {
    const position = computeMultiSelectDropdownPosition({
      triggerRect: { top: 690, bottom: 732, left: 360, right: 920, width: 560 },
      viewport,
      boundaryRect: modalBodyBounds,
      optionCount: 4,
    });

    expect(position.hidden).toBe(false);
    expect(position.direction).toBe('up');
    expect(position.top).toBeNull();
    expect(position.bottom).toBe(viewport.height - 690 + DROPDOWN_GAP);
    expect(position.left).toBe(360);
    expect(position.width).toBe(560);
    expect(position.maxHeight).toBe(MAX_DROPDOWN_HEIGHT);
  });

  it('opens downward when there is enough space inside the modal body below the trigger', () => {
    const position = computeMultiSelectDropdownPosition({
      triggerRect: { top: 300, bottom: 342, left: 360, right: 920, width: 560 },
      viewport,
      boundaryRect: modalBodyBounds,
      optionCount: 4,
    });

    expect(position.hidden).toBe(false);
    expect(position.direction).toBe('down');
    expect(position.top).toBe(342 + DROPDOWN_GAP);
    expect(position.bottom).toBeNull();
    expect(position.maxHeight).toBe(MAX_DROPDOWN_HEIGHT);
  });

  it('opens downward over the boundary when neither side fits inside a short container and viewport below has more room', () => {
    const shortContainer = { top: 200, bottom: 320 };
    const position = computeMultiSelectDropdownPosition({
      triggerRect: { top: 240, bottom: 282, left: 300, right: 800, width: 500 },
      viewport,
      boundaryRect: shortContainer,
      optionCount: 6,
    });

    expect(position.hidden).toBe(false);
    expect(position.direction).toBe('down');
    expect(position.top).toBe(282 + DROPDOWN_GAP);
    expect(position.maxHeight).toBe(MAX_DROPDOWN_HEIGHT);
  });

  it('opens upward when outside a scroll container and near the bottom of the viewport', () => {
    const position = computeMultiSelectDropdownPosition({
      triggerRect: { top: 790, bottom: 832, left: 100, right: 500, width: 400 },
      viewport,
      boundaryRect: null,
      optionCount: 5,
    });

    expect(position.hidden).toBe(false);
    expect(position.direction).toBe('up');
    expect(position.bottom).toBe(viewport.height - 790 + DROPDOWN_GAP);
    expect(position.top).toBeNull();
  });

  it('marks the dropdown hidden when the trigger scrolls completely out of its container', () => {
    const scrolledPastTop = computeMultiSelectDropdownPosition({
      triggerRect: { top: 60, bottom: 102, left: 360, right: 920, width: 560 },
      viewport,
      boundaryRect: modalBodyBounds,
      optionCount: 3,
    });
    expect(scrolledPastTop.hidden).toBe(true);

    const scrolledPastBottom = computeMultiSelectDropdownPosition({
      triggerRect: { top: 765, bottom: 807, left: 360, right: 920, width: 560 },
      viewport,
      boundaryRect: modalBodyBounds,
      optionCount: 3,
    });
    expect(scrolledPastBottom.hidden).toBe(true);
  });

  it('clamps horizontal bounds and maxHeight to stay inside small viewports', () => {
    const smallViewport = { width: 320, height: 220 };
    const position = computeMultiSelectDropdownPosition({
      triggerRect: { top: 20, bottom: 62, left: 40, right: 440, width: 400 },
      viewport: smallViewport,
      boundaryRect: null,
      optionCount: 10,
    });

    expect(position.hidden).toBe(false);
    expect(position.direction).toBe('down');
    expect(position.left).toBe(VIEWPORT_MARGIN);
    expect(position.width).toBe(smallViewport.width - VIEWPORT_MARGIN * 2);
    expect(position.maxHeight).toBe(
      smallViewport.height - 62 - DROPDOWN_GAP - VIEWPORT_MARGIN,
    );
  });

  it('estimates dropdown height with a cap at MAX_DROPDOWN_HEIGHT', () => {
    expect(estimateDropdownHeight(0)).toBe(92);
    expect(estimateDropdownHeight(3)).toBe(164);
    expect(estimateDropdownHeight(20)).toBe(MAX_DROPDOWN_HEIGHT);
  });
});
