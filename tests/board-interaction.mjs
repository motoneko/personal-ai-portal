import assert from "node:assert/strict";

export async function simultaneousStrokes(endpoints) {
  let prepared = 0,
    release;
  const start = new Promise((resolve) => {
    release = resolve;
  });
  const ready = () => {
    if (++prepared === endpoints.length) release();
    return start;
  };
  const outcomes = await Promise.allSettled(
    endpoints.map(({ page, frame, observer, ...options }) =>
      liveStroke(page, frame, observer, { ...options, ready }).catch(
        (error) => {
          release();
          throw error;
        },
      ),
    ),
  );
  const failure = outcomes.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
  return outcomes.map((result) => result.value);
}

export async function liveStroke(
  page,
  frame,
  observer,
  { x = 410, y = 260, ready = async () => {}, framePaced = false } = {},
) {
  const penTool = frame.getByTestId("toolbar-freedraw");
  await penTool.locator("..").click();
  assert.equal(await penTool.isChecked(), true);
  const before = await frame.evaluate(() => window.boardSent.length);
  await frame.evaluate(() => {
    window.boardStrokeEvents = [];
    window.boardStrokeController = new AbortController();
    for (const type of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
    ]) {
      document.addEventListener(
        type,
        (event) => {
          if (event.target.tagName === "CANVAS")
            window.boardStrokeEvents.push({
              type,
              buttons: event.buttons,
              pointerType: event.pointerType,
            });
        },
        { capture: true, signal: window.boardStrokeController.signal },
      );
    }
  });
  const box = await frame.locator("canvas.interactive").boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + x, box.y + y);
  // Finish both toolbar interactions before either simulated user starts a
  // stroke. A late tool click must not steal focus from the other held pointer.
  await ready();
  await page.mouse.down();
  try {
    for (let i = 1; i <= 80; i++) {
      await page.mouse.move(
        box.x + x + i * 2,
        box.y + y + Math.sin(i / 8) * 35,
      );
      // WebKit can coalesce native mouse input between compositor frames on
      // loaded CI hosts. Pace tablet input by the canvas frame, not Node's
      // wall clock, so the fixture actually draws intermediate points. This
      // is inside the held stroke; never wait for transport after drawing.
      if (framePaced)
        await frame.evaluate(() => new Promise(requestAnimationFrame));
      else await new Promise((resolve) => setTimeout(resolve, 16));
    }
    // Inspect while the pointer is STILL DOWN, without pausing to wait for a
    // debounced send. An independent deterministic test also covers 60 Hz input.
    const id = await frame.evaluate(
      (start) =>
        window.boardSent
          .slice(start)
          .flatMap((m) => m.elements || [])
          .find((e) => e.type === "freedraw" && !e.isDeleted)?.id,
      before,
    );
    assert.ok(id, "a stroke must be transmitted before the pointer is lifted");
    const versions = await observer.evaluate(
      (id) =>
        new Set(
          window.boardEvents
            .filter((m) => m.type === "patch")
            .flatMap((m) => m.elements || [])
            .filter((e) => e.id === id && e.points?.length > 2)
            .map((e) => e.version),
        ).size,
      id,
    );
    assert.ok(
      versions >= 3,
      `the other participant must see the stroke grow before pointerup: received ${versions} versions; sender ${JSON.stringify(
        await frame.evaluate(
          ([start, id]) => ({
            visibility: document.visibilityState,
            versions: window.boardSent
              .slice(start)
              .flatMap((m) => m.elements || [])
              .filter((e) => e.id === id)
              .map((e) => e.version),
            sent: window.boardSent
              .slice(start)
              .filter((m) => m.type === "patch")
              .map((m) => ({
                id: m.id,
                elements: m.elements.map((e) => ({
                  id: e.id,
                  version: e.version,
                  points: e.points?.length,
                })),
              })),
            received: window.boardEvents
              .filter((m) => m.type === "ack" || m.type === "error")
              .map((m) => ({ type: m.type, id: m.id, error: m.error })),
            status: [...document.querySelectorAll('[role="status"]')].map(
              (e) => e.textContent,
            ),
            pointerEvents: Object.entries(
              Object.groupBy(
                window.boardStrokeEvents,
                (e) => `${e.type}:${e.buttons}:${e.pointerType}`,
              ),
            ).map(([event, events]) => [event, events.length]),
          }),
          [before, id],
        ),
      )}; observer ${await observer.evaluate(() => document.visibilityState)}`,
    );
    return id;
  } finally {
    await page.mouse.up();
    await frame.evaluate(() => window.boardStrokeController.abort());
  }
}

export async function uniformButtons(frame) {
  // Animal Island modals enter with a scale animation. Measure settled touch
  // targets, keeping the exact 44px assertion rather than accepting a smaller size.
  await frame.locator(".board-button:visible").evaluateAll(async (buttons) => {
    const animations = new Set();
    for (const button of buttons) {
      for (let node = button; node; node = node.parentElement) {
        for (const animation of node.getAnimations()) {
          if (
            animation.playState === "running" &&
            animation.effect.getComputedTiming().iterations !== Infinity
          )
            animations.add(animation);
        }
      }
    }
    await Promise.all(
      [...animations].map((animation) => animation.finished.catch(() => {})),
    );
  });
  const buttons = await frame
    .locator(".board-button:visible")
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const css = getComputedStyle(node),
          rect = node.getBoundingClientRect();
        return {
          height: rect.height,
          cssHeight: css.height,
          font: css.fontSize,
          padding: css.paddingInline,
          width: rect.width,
        };
      }),
    );
  assert.ok(buttons.length >= 2);
  for (const button of buttons) {
    assert.equal(
      Math.round(button.height * 10000) / 10000,
      44,
      "all workspace action buttons use a 44px touch target",
    );
    assert.equal(button.cssHeight, "44px");
    assert.equal(button.font, "14px");
    assert.equal(button.padding, "16px");
    assert.ok(button.width >= 96);
  }
}

export async function viewportFullscreen(page, frame) {
  await page.waitForFunction(() => {
    const el =
      document.querySelector("iframe.drawing-fullscreen") ||
      document.querySelector(".board-shell");
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return (
      Math.abs(r.x) < 1 &&
      Math.abs(r.y) < 1 &&
      Math.abs(r.width - innerWidth) < 2 &&
      Math.abs(r.height - innerHeight) < 2
    );
  });
  const rect = await frame.locator("canvas.interactive").boundingBox();
  assert.ok(
    rect.width > 500 && rect.height > 300,
    "fullscreen must leave usable drawing space",
  );
}
