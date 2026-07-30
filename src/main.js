import { createController } from "./application/controller.js";
import { APP_VERSION, BUILD_META_URL, INPUT_LOCK_MS } from "./config.js";
import { createFileDelivery } from "./infrastructure/file-delivery.js";
import { createLocalStorageRepository } from "./infrastructure/local-storage-repository.js";
import {
  browserMonotonicClock,
  browserWallClock,
  createIdGenerator,
} from "./infrastructure/platform.js";
import { createPwaClient } from "./infrastructure/pwa-client.js";
import { createSoundPlayer } from "./infrastructure/sound-player.js";
import { bindEvents } from "./ui/bind-events.js";
import { createRenderer } from "./ui/render.js";

const renderer = createRenderer(document);
const controller = createController({
  repository: createLocalStorageRepository(window.localStorage, { appVersion: APP_VERSION }),
  wallClock: browserWallClock,
  monotonicClock: browserMonotonicClock,
  idGenerator: createIdGenerator(window.crypto),
  pwaClient: createPwaClient({ metaUrl: BUILD_META_URL }),
  fileDelivery: createFileDelivery(),
  soundPlayer: createSoundPlayer(),
  renderer,
  appVersion: APP_VERSION,
  inputLockMs: INPUT_LOCK_MS,
});

bindEvents({
  documentObject: document,
  windowObject: window,
  dispatch: (action) => controller.dispatch(action),
});

controller.start();
