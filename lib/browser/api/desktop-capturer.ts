import { BaseWindow } from 'electron/main';

const { createDesktopCapturer, isDisplayMediaSystemPickerAvailable, getRestoreToken } = process._linkedBinding(
  'electron_browser_desktop_capturer'
);

const deepEqual = (a: ElectronInternal.GetSourcesOptions, b: ElectronInternal.GetSourcesOptions) =>
  JSON.stringify(a) === JSON.stringify(b);

let currentlyRunning: {
  options: ElectronInternal.GetSourcesOptions;
  getSources: Promise<ElectronInternal.GetSourcesResult[]>;
}[] = [];

const persistModes = new Set(['transient', 'persistent']);

function isValid(options: Electron.SourcesOptions) {
  if (!Array.isArray(options?.types)) return false;
  if (options.persistMode != null && !persistModes.has(options.persistMode)) return false;
  if (options.restoreToken != null && typeof options.restoreToken !== 'string') return false;
  return !options.restoreToken || options.persistMode != null;
}

export { isDisplayMediaSystemPickerAvailable, getRestoreToken };

export async function getSources(args: Electron.SourcesOptions) {
  if (!isValid(args)) throw new Error('Invalid options');

  const captureWindow = args.types.includes('window');
  const captureScreen = args.types.includes('screen');

  const { thumbnailSize = { width: 150, height: 150 } } = args;
  const { fetchWindowIcons = false } = args;
  const persistent = args.persistMode === 'persistent';
  const restoreToken = args.restoreToken ?? '';

  const options = {
    captureWindow,
    captureScreen,
    thumbnailSize,
    fetchWindowIcons,
    persistent,
    restoreToken
  };

  for (const running of currentlyRunning) {
    if (deepEqual(running.options, options)) {
      // If a request is currently running for the same options
      // return that promise
      return running.getSources;
    }
  }

  const nonResizableWindows = new Set<number>();
  if (process.platform === 'darwin') {
    // ScreenCaptureKit can temporarily make a non-resizable window resizable.
    // An overlapping request must not restore that temporary state.
    for (const win of BaseWindow.getAllWindows()) {
      if (!win.resizable) nonResizableWindows.add(win.id);
    }
  }

  let resolveGetSources!: (value: ElectronInternal.GetSourcesResult[]) => void;
  let rejectGetSources!: (reason?: any) => void;

  const getSources = new Promise<ElectronInternal.GetSourcesResult[]>((resolve, reject) => {
    resolveGetSources = resolve;
    rejectGetSources = reject;
  });

  // Register in currentlyRunning BEFORE startHandling so that synchronous
  // completion (e.g. when no capturers are created) can properly clean up.
  currentlyRunning.push({ options, getSources });

  let capturer: ElectronInternal.DesktopCapturer | null = createDesktopCapturer();

  const stopRunning = () => {
    if (capturer) {
      delete capturer._onerror;
      delete capturer._onfinished;
      capturer = null;

      if (nonResizableWindows.size > 0) {
        for (const win of BaseWindow.getAllWindows()) {
          if (nonResizableWindows.has(win.id) && win.resizable) {
            win.resizable = false;
          }
        }
      }
    }
    // Remove from currentlyRunning once we resolve or reject
    currentlyRunning = currentlyRunning.filter((running) => running.options !== options);
  };

  capturer._onerror = (error: string) => {
    stopRunning();
    rejectGetSources(error);
  };

  capturer._onfinished = (sources: Electron.DesktopCapturerSource[]) => {
    stopRunning();
    resolveGetSources(sources);
  };

  capturer.startHandling(captureWindow, captureScreen, thumbnailSize, fetchWindowIcons, persistent, restoreToken);

  return getSources;
}
