function required(documentObject, selector) {
  const element = documentObject.querySelector(selector);
  if (!element) {
    throw new Error(`Missing required element: ${selector}`);
  }
  return element;
}

function setText(element, value) {
  const text = value ?? "";
  if (element.textContent !== text) {
    element.textContent = text;
  }
}

function recoveryRow(documentObject, item) {
  const row = documentObject.createElement("div");
  row.className = "recovery-row";
  const description = documentObject.createElement("div");
  const title = documentObject.createElement("strong");
  const meta = documentObject.createElement("span");
  title.textContent = item.statusLabel;
  meta.textContent = item.createdLabel;
  description.append(title, meta);

  const actions = documentObject.createElement("div");
  actions.className = "recovery-actions";
  const download = documentObject.createElement("button");
  download.type = "button";
  download.className = "small-command-button";
  download.dataset.recoveryAction = "download";
  download.dataset.recoveryId = item.recoveryId;
  download.textContent = "下载";
  actions.append(download);
  if (item.valid) {
    const restore = documentObject.createElement("button");
    restore.type = "button";
    restore.className = "small-danger-button";
    restore.dataset.recoveryAction = "restore";
    restore.dataset.recoveryId = item.recoveryId;
    restore.textContent = "恢复";
    actions.append(restore);
  }
  row.append(description, actions);
  return row;
}

function renderRecoveries(documentObject, container, recoveries) {
  container.replaceChildren();
  if (recoveries.length === 0) {
    const empty = documentObject.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "暂无隔离副本";
    container.append(empty);
    return;
  }
  for (const recovery of recoveries) {
    container.append(recoveryRow(documentObject, recovery));
  }
}

function historyBlock(documentObject, session) {
  const details = documentObject.createElement("details");
  details.className = "history-session";
  details.open = session.active;
  const summary = documentObject.createElement("summary");
  const title = documentObject.createElement("strong");
  const meta = documentObject.createElement("span");
  title.textContent = session.title;
  meta.textContent = session.summary;
  summary.append(title, meta);
  const list = documentObject.createElement("ol");
  list.className = "history-list";
  for (const item of session.events) {
    const row = documentObject.createElement("li");
    const time = documentObject.createElement("time");
    const name = documentObject.createElement("strong");
    const delta = documentObject.createElement("span");
    time.dateTime = item.occurredAt;
    time.textContent = item.timeLabel;
    name.textContent = item.typeLabel;
    delta.textContent = item.deltaLabel;
    row.append(time, name, delta);
    list.append(row);
  }
  details.append(summary, list);
  return details;
}

export function createRenderer(documentObject = document) {
  const elements = {
    counterView: required(documentObject, "#counter-view"),
    settingsView: required(documentObject, "#settings-view"),
    protectionView: required(documentObject, "#protection-view"),
    groupLabel: required(documentObject, "#group-label"),
    completedLabel: required(documentObject, "#completed-label"),
    mRing: required(documentObject, "#m-ring"),
    advanceButton: required(documentObject, "#advance-button"),
    slotNumber: required(documentObject, "#slot-number"),
    zMarker: required(documentObject, "#z-marker"),
    liveState: required(documentObject, "#live-state"),
    alertMessage: required(documentObject, "#alert-message"),
    undoButton: required(documentObject, "#undo-button"),
    saveStatus: required(documentObject, "#save-status"),
    offlineStatus: required(documentObject, "#offline-status"),
    settingsSaveStatus: required(documentObject, "#settings-save-status"),
    settingsOfflineStatus: required(documentObject, "#settings-offline-status"),
    retrySaveButton: required(documentObject, "#retry-save-button"),
    prepareOfflineButton: required(documentObject, "#prepare-offline-button"),
    soundToggle: required(documentObject, "#sound-toggle"),
    exportJsonButton: required(documentObject, "#export-json-button"),
    exportCsvButton: required(documentObject, "#export-csv-button"),
    newSessionButton: required(documentObject, "#new-session-button"),
    settingsMessage: required(documentObject, "#settings-message"),
    historyCount: required(documentObject, "#history-count"),
    historyList: required(documentObject, "#history-list"),
    recoveryCount: required(documentObject, "#recovery-count"),
    recoveryList: required(documentObject, "#recovery-list"),
    protectionRecoveryList: required(documentObject, "#protection-recovery-list"),
    protectionReason: required(documentObject, "#protection-reason"),
    protectionMessage: required(documentObject, "#protection-message"),
    downloadProtectedButton: required(documentObject, "#download-protected-button"),
    resetProtectedButton: required(documentObject, "#reset-protected-button"),
  };
  let flashTimer = null;
  let historySignature = null;
  let recoverySignature = null;

  function updateRecoveries(model) {
    const signature = model.recoveries
      .map((item) => `${item.recoveryId}:${item.valid}:${item.createdLabel}`)
      .join("|");
    if (signature === recoverySignature) return;
    recoverySignature = signature;
    setText(elements.recoveryCount, `${model.recoveries.length} 个`);
    renderRecoveries(documentObject, elements.recoveryList, model.recoveries);
    renderRecoveries(documentObject, elements.protectionRecoveryList, model.recoveries);
  }

  function render(model) {
    elements.protectionView.hidden = !model.protectedMode;
    elements.counterView.hidden = model.protectedMode || model.view !== "counter";
    elements.settingsView.hidden = model.protectedMode || model.view !== "settings";

    setText(elements.protectionReason, model.protectionReason || "INVALID_SNAPSHOT");
    setText(elements.protectionMessage, model.settingsMessage);
    elements.downloadProtectedButton.disabled = !model.protectedDownloadAvailable;
    elements.resetProtectedButton.disabled = !model.protectedResetAllowed;
    if (model.protectedMode) updateRecoveries(model);

    if (model.counter) {
      const counter = model.counter;
      setText(
        elements.groupLabel,
        `当前第 ${counter.currentGroup} 个五把组 · 第 ${counter.currentSlot} 把`,
      );
      setText(elements.completedLabel, `已完成 ${counter.completedHands} 把`);
      setText(elements.slotNumber, String(counter.currentSlot));
      elements.advanceButton.setAttribute(
        "aria-label",
        `完成第 ${counter.currentHand} 把并进入下一把`,
      );
      elements.mRing.classList.toggle("is-visible", counter.showM);
      elements.mRing.setAttribute("aria-hidden", String(!counter.showM));
      elements.zMarker.classList.toggle("is-visible", counter.showZ);
      elements.zMarker.setAttribute("aria-hidden", String(!counter.showZ));
      const announcement = `第 ${counter.currentGroup} 个五把组，第 ${counter.currentSlot} 把`
        + (counter.showM ? "，M 提示" : "")
        + (counter.showZ ? "，Z 提示" : "");
      setText(elements.liveState, announcement);
    }

    elements.advanceButton.disabled = model.blocked;
    elements.undoButton.disabled = model.undoDisabled;
    elements.soundToggle.disabled = model.blocked;
    elements.newSessionButton.disabled = model.blocked;
    elements.soundToggle.checked = model.soundEnabled;
    elements.retrySaveButton.hidden = !model.retryVisible;
    elements.retrySaveButton.disabled = model.blocked;
    elements.prepareOfflineButton.disabled = model.pwaPreparing;
    setText(
      elements.prepareOfflineButton,
      model.pwaPreparing ? "正在准备离线" : "重新准备离线",
    );

    setText(elements.saveStatus, model.save.label);
    setText(elements.settingsSaveStatus, model.save.label);
    elements.saveStatus.dataset.state = model.save.state;
    elements.settingsSaveStatus.dataset.state = model.save.state;
    setText(elements.offlineStatus, model.pwa.label);
    setText(elements.settingsOfflineStatus, model.pwa.label);
    elements.offlineStatus.dataset.state = model.pwa.state;
    elements.settingsOfflineStatus.dataset.state = model.pwa.state;

    elements.alertMessage.hidden = !model.alert;
    setText(elements.alertMessage, model.alert);
    setText(elements.settingsMessage, model.settingsMessage);
    if (model.view === "settings" && !model.protectedMode) {
      const nextHistorySignature = model.historySessions
        .map((session) => `${session.id}:${session.events.map((item) => item.id).join(",")}`)
        .join("|");
      setText(elements.historyCount, `${model.historyEventCount} 次操作`);
      if (nextHistorySignature !== historySignature) {
        historySignature = nextHistorySignature;
        elements.historyList.replaceChildren(...model.historySessions.map((session) => (
          historyBlock(documentObject, session)
        )));
      }
      updateRecoveries(model);
    }
  }

  function flashAdvance() {
    if (flashTimer !== null) {
      globalThis.clearTimeout(flashTimer);
    }
    elements.advanceButton.classList.remove("is-flashing");
    // Force the class transition to restart for a later accepted activation.
    void elements.advanceButton.offsetWidth;
    elements.advanceButton.classList.add("is-flashing");
    flashTimer = globalThis.setTimeout(() => {
      elements.advanceButton.classList.remove("is-flashing");
      flashTimer = null;
    }, 120);
  }

  return Object.freeze({ render, flashAdvance });
}
