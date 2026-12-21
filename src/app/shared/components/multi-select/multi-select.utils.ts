export interface RectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
}

export interface VerticalBounds {
  top: number;
  bottom: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface MultiSelectPositionInput {
  triggerRect: RectLike;
  viewport: ViewportSize;
  boundaryRect: VerticalBounds | null;
  optionCount: number;
}

export interface MultiSelectDropdownPosition {
  direction: 'up' | 'down';
  left: number;
  width: number;
  top: number | null;
  bottom: number | null;
  maxHeight: number;
  hidden: boolean;
}

export const DROPDOWN_GAP = 4;
export const VIEWPORT_MARGIN = 8;
export const MAX_DROPDOWN_HEIGHT = 240;
export const MIN_DROPDOWN_HEIGHT = 48;
const ESTIMATED_HEADER_HEIGHT = 56;
const ESTIMATED_OPTION_HEIGHT = 36;

export function estimateDropdownHeight(optionCount: number): number {
  const rowCount = Math.max(1, optionCount);
  return Math.min(
    MAX_DROPDOWN_HEIGHT,
    ESTIMATED_HEADER_HEIGHT + rowCount * ESTIMATED_OPTION_HEIGHT,
  );
}

export function computeMultiSelectDropdownPosition(
  input: MultiSelectPositionInput,
): MultiSelectDropdownPosition {
  const { triggerRect, viewport, boundaryRect, optionCount } = input;

  const outsideViewport =
    triggerRect.bottom <= 0 || triggerRect.top >= viewport.height;
  const outsideBoundary =
    boundaryRect !== null &&
    (triggerRect.bottom <= boundaryRect.top ||
      triggerRect.top >= boundaryRect.bottom);

  if (outsideViewport || outsideBoundary) {
    return {
      direction: 'down',
      left: triggerRect.left,
      width: triggerRect.width,
      top: null,
      bottom: null,
      maxHeight: MAX_DROPDOWN_HEIGHT,
      hidden: true,
    };
  }

  const estimatedHeight = estimateDropdownHeight(optionCount);
  const viewportSpaceBelow = Math.max(
    0,
    viewport.height - triggerRect.bottom - DROPDOWN_GAP - VIEWPORT_MARGIN,
  );
  const viewportSpaceAbove = Math.max(
    0,
    triggerRect.top - DROPDOWN_GAP - VIEWPORT_MARGIN,
  );

  let direction: 'up' | 'down' = 'down';

  if (boundaryRect) {
    const visibleBottom = Math.min(
      viewport.height - VIEWPORT_MARGIN,
      boundaryRect.bottom,
    );
    const visibleTop = Math.max(VIEWPORT_MARGIN, boundaryRect.top);
    const containerSpaceBelow = Math.max(
      0,
      visibleBottom - triggerRect.bottom - DROPDOWN_GAP,
    );
    const containerSpaceAbove = Math.max(
      0,
      triggerRect.top - visibleTop - DROPDOWN_GAP,
    );

    if (containerSpaceBelow < estimatedHeight) {
      if (containerSpaceAbove >= estimatedHeight) {
        direction = 'up';
      } else if (
        containerSpaceAbove > containerSpaceBelow &&
        viewportSpaceAbove >= estimatedHeight
      ) {
        direction = 'up';
      } else if (
        viewportSpaceBelow < estimatedHeight &&
        viewportSpaceAbove > viewportSpaceBelow
      ) {
        direction = 'up';
      }
    }
  } else if (
    viewportSpaceBelow < estimatedHeight &&
    viewportSpaceAbove > viewportSpaceBelow
  ) {
    direction = 'up';
  }

  const availableViewportSpace =
    direction === 'up' ? viewportSpaceAbove : viewportSpaceBelow;
  const maxHeight = Math.min(
    MAX_DROPDOWN_HEIGHT,
    Math.max(MIN_DROPDOWN_HEIGHT, Math.floor(availableViewportSpace)),
  );

  const maxWidth = Math.max(0, viewport.width - VIEWPORT_MARGIN * 2);
  const width = Math.min(triggerRect.width, maxWidth);
  const left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(triggerRect.left, viewport.width - width - VIEWPORT_MARGIN),
  );

  return {
    direction,
    left,
    width,
    top: direction === 'down' ? triggerRect.bottom + DROPDOWN_GAP : null,
    bottom:
      direction === 'up'
        ? viewport.height - triggerRect.top + DROPDOWN_GAP
        : null,
    maxHeight,
    hidden: false,
  };
}
