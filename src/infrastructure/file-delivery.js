function failure(code, error) {
  return Object.freeze({ ok: false, code, error });
}

function defaultScheduleCleanup(callback) {
  globalThis.setTimeout(callback, 0);
}

/**
 * Creates an iPhone-oriented file delivery adapter with injectable browser APIs.
 */
export function createFileDelivery({
  FileConstructor = globalThis.File,
  navigatorObject = globalThis.navigator,
  documentObject = globalThis.document,
  urlApi = globalThis.URL,
  scheduleCleanup = defaultScheduleCleanup,
  shareTitle = "五把计数器数据",
} = {}) {
  async function deliver({ filename, mimeType, text }) {
    let file;
    try {
      if (typeof FileConstructor !== "function"
          || typeof filename !== "string" || filename.length === 0
          || typeof mimeType !== "string" || mimeType.length === 0
          || typeof text !== "string") {
        throw new TypeError("Invalid file delivery input");
      }
      file = new FileConstructor([text], filename, { type: mimeType });
    } catch (error) {
      return failure("EXPORT_FAILED", error);
    }

    let canShare;
    try {
      canShare = typeof navigatorObject?.share === "function"
        && typeof navigatorObject?.canShare === "function"
        && navigatorObject.canShare({ files: [file] }) === true;
    } catch {
      canShare = false;
    }

    if (canShare) {
      try {
        await navigatorObject.share({ files: [file], title: shareTitle });
        return Object.freeze({ ok: true, method: "share" });
      } catch (error) {
        return error?.name === "AbortError"
          ? failure("SHARE_CANCELLED", error)
          : failure("EXPORT_FAILED", error);
      }
    }

    let objectUrl = null;
    let link = null;
    try {
      if (typeof urlApi?.createObjectURL !== "function"
          || typeof urlApi?.revokeObjectURL !== "function"
          || typeof documentObject?.createElement !== "function"
          || !documentObject.body) {
        throw new TypeError("Download APIs are unavailable");
      }
      objectUrl = urlApi.createObjectURL(file);
      link = documentObject.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      documentObject.body.appendChild(link);
      link.click();
      const urlToRevoke = objectUrl;
      objectUrl = null;
      try {
        scheduleCleanup(() => urlApi.revokeObjectURL(urlToRevoke));
      } catch {
        urlApi.revokeObjectURL(urlToRevoke);
      }
      return Object.freeze({ ok: true, method: "download" });
    } catch (error) {
      return failure("EXPORT_FAILED", error);
    } finally {
      link?.remove();
      if (objectUrl !== null) {
        urlApi?.revokeObjectURL?.(objectUrl);
      }
    }
  }

  return Object.freeze({ deliver });
}
