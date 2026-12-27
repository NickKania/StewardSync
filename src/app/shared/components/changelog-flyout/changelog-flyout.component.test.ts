import "@angular/compiler";
import {
  createEnvironmentInjector, Injector, runInInjectionContext, ɵEffectScheduler,
  ɵINJECTOR_SCOPE, type EnvironmentInjector,
} from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { expect, it, spyOn } from "bun:test";
import { ChangelogFlyoutComponent } from "./changelog-flyout.component";

it("keeps a failed fetch visible until the flyout reopens", async () => {
  const injector = createEnvironmentInjector([
    { provide: ɵINJECTOR_SCOPE, useValue: "root" },
  ], Injector.NULL as EnvironmentInjector);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true, value: { baseURI: "https://example.test/" },
  });
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
  const errorSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const page = runInInjectionContext(injector, () => new ChangelogFlyoutComponent());
    const open = page.isOpen[SIGNAL];
    const flush = () => injector.get(ɵEffectScheduler).flush();
    open.applyValueToInputSignal(open, true);
    flush();
    await Promise.resolve();
    flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(page.isLoading()).toBeFalse();
    expect(page.errorMessage()).toContain("Unable to load");
    open.applyValueToInputSignal(open, false);
    flush();
    open.applyValueToInputSignal(open, true);
    flush();
    await Promise.resolve();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  } finally {
    injector.destroy();
    fetchSpy.mockRestore();
    errorSpy.mockRestore();
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
