function required(documentObject, selector) {
  const element = documentObject.querySelector(selector);
  if (!element) throw new Error(`Missing required element: ${selector}`);
  return element;
}

export function bindEvents({ documentObject = document, windowObject = window, dispatch }) {
  const advanceButton = required(documentObject, "#advance-button");
  const newSessionDialog = required(documentObject, "#new-session-dialog");
  let pointerStart = null;
  let suppressActivation = false;

  advanceButton.addEventListener("pointerdown", (event) => {
    pointerStart = { x: event.clientX, y: event.clientY };
    suppressActivation = false;
  });
  advanceButton.addEventListener("pointermove", (event) => {
    if (!pointerStart) return;
    if (Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 12) {
      suppressActivation = true;
    }
  });
  advanceButton.addEventListener("pointercancel", () => {
    pointerStart = null;
    suppressActivation = true;
    globalThis.setTimeout(() => {
      suppressActivation = false;
    }, 0);
  });
  advanceButton.addEventListener("click", () => {
    pointerStart = null;
    if (suppressActivation) {
      suppressActivation = false;
      return;
    }
    dispatch({ type: "advance" });
  });

  required(documentObject, "#undo-button").addEventListener("click", () => dispatch({ type: "undo" }));
  required(documentObject, "#settings-button").addEventListener("click", () => (
    dispatch({ type: "openSettings" })
  ));
  required(documentObject, "#back-button").addEventListener("click", () => (
    dispatch({ type: "closeSettings" })
  ));
  required(documentObject, "#retry-save-button").addEventListener("click", () => (
    dispatch({ type: "retrySave" })
  ));
  required(documentObject, "#prepare-offline-button").addEventListener("click", () => (
    dispatch({ type: "prepareOffline" })
  ));
  required(documentObject, "#sound-toggle").addEventListener("change", (event) => {
    dispatch({ type: "setSound", enabled: event.currentTarget.checked });
  });
  required(documentObject, "#export-json-button").addEventListener("click", () => (
    dispatch({ type: "exportJson" })
  ));
  required(documentObject, "#export-csv-button").addEventListener("click", () => (
    dispatch({ type: "exportCsv" })
  ));
  required(documentObject, "#new-session-button").addEventListener("click", () => {
    newSessionDialog.showModal();
  });
  required(documentObject, "#confirm-new-session").addEventListener("click", (event) => {
    event.preventDefault();
    newSessionDialog.close("confirm");
    dispatch({ type: "startNewSession" });
  });
  required(documentObject, "#download-protected-button").addEventListener("click", () => (
    dispatch({ type: "downloadProtectedRaw" })
  ));
  required(documentObject, "#reset-protected-button").addEventListener("click", () => {
    const confirmed = windowObject.confirm(
      "原数据会先逐字保留到隔离副本，然后新场从第 1 把开始。继续吗？",
    );
    if (confirmed) dispatch({ type: "replaceProtected" });
  });

  function handleRecoveryAction(event) {
    const button = event.target.closest("[data-recovery-action]");
    if (!button) return;
    const recoveryId = button.dataset.recoveryId;
    if (button.dataset.recoveryAction === "download") {
      dispatch({ type: "downloadRecovery", recoveryId });
      return;
    }
    const confirmed = windowObject.confirm(
      "恢复该副本会先隔离当前数据，然后整体替换当前场次。确认恢复吗？",
    );
    if (confirmed) dispatch({ type: "restoreRecovery", recoveryId });
  }
  required(documentObject, "#recovery-list").addEventListener("click", handleRecoveryAction);
  required(documentObject, "#protection-recovery-list").addEventListener(
    "click",
    handleRecoveryAction,
  );

  windowObject.addEventListener("storage", (event) => {
    dispatch({ type: "externalStorageChange", key: event.key, newValue: event.newValue });
  });
}
