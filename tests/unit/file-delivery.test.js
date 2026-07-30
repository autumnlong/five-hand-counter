import { describe, expect, it, vi } from "vitest";

import { createFileDelivery } from "../../src/infrastructure/file-delivery.js";

class FakeFile {
  constructor(parts, name, options) {
    this.parts = parts;
    this.name = name;
    this.type = options.type;
  }
}

const artifact = {
  filename: "five-hand-counter-20260731T010203Z.json",
  mimeType: "application/json;charset=utf-8",
  text: "{}\n",
};

describe("createFileDelivery", () => {
  it("prefers Web Share files when the capability is available", async () => {
    const navigatorObject = {
      canShare: vi.fn(() => true),
      share: vi.fn(async () => undefined),
    };
    const result = await createFileDelivery({
      FileConstructor: FakeFile,
      navigatorObject,
    }).deliver(artifact);

    expect(result).toEqual({ ok: true, method: "share" });
    const file = navigatorObject.canShare.mock.calls[0][0].files[0];
    expect(file).toMatchObject({ name: artifact.filename, type: artifact.mimeType });
    expect(navigatorObject.share).toHaveBeenCalledWith({
      files: [file],
      title: "五把计数器数据",
    });
  });

  it("maps a cancelled share to SHARE_CANCELLED without falling back", async () => {
    const cancellation = Object.assign(new Error("cancelled"), { name: "AbortError" });
    const navigatorObject = {
      canShare: vi.fn(() => true),
      share: vi.fn(async () => { throw cancellation; }),
    };
    const result = await createFileDelivery({
      FileConstructor: FakeFile,
      navigatorObject,
    }).deliver(artifact);

    expect(result.ok).toBe(false);
    expect(result.code).toBe("SHARE_CANCELLED");
  });

  it("falls back to a download and releases the Blob URL after delivery", async () => {
    const cleanup = [];
    const link = { click: vi.fn(), remove: vi.fn() };
    const documentObject = {
      body: { appendChild: vi.fn() },
      createElement: vi.fn(() => link),
    };
    const urlApi = {
      createObjectURL: vi.fn(() => "blob:export"),
      revokeObjectURL: vi.fn(),
    };
    const result = await createFileDelivery({
      FileConstructor: FakeFile,
      navigatorObject: {},
      documentObject,
      urlApi,
      scheduleCleanup: (callback) => cleanup.push(callback),
    }).deliver(artifact);

    expect(result).toEqual({ ok: true, method: "download" });
    expect(link).toMatchObject({ href: "blob:export", download: artifact.filename });
    expect(link.click).toHaveBeenCalledOnce();
    expect(link.remove).toHaveBeenCalledOnce();
    expect(urlApi.revokeObjectURL).not.toHaveBeenCalled();
    cleanup[0]();
    expect(urlApi.revokeObjectURL).toHaveBeenCalledWith("blob:export");
  });

  it("reports EXPORT_FAILED and cleans up when download activation throws", async () => {
    const link = {
      click: vi.fn(() => { throw new Error("blocked"); }),
      remove: vi.fn(),
    };
    const urlApi = {
      createObjectURL: vi.fn(() => "blob:failed"),
      revokeObjectURL: vi.fn(),
    };
    const result = await createFileDelivery({
      FileConstructor: FakeFile,
      navigatorObject: {},
      documentObject: {
        body: { appendChild: vi.fn() },
        createElement: vi.fn(() => link),
      },
      urlApi,
    }).deliver(artifact);

    expect(result.ok).toBe(false);
    expect(result.code).toBe("EXPORT_FAILED");
    expect(link.remove).toHaveBeenCalledOnce();
    expect(urlApi.revokeObjectURL).toHaveBeenCalledWith("blob:failed");
  });
});
