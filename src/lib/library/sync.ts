const CHANNEL = 'clausewise:library';

export interface LibraryChannel {
  readonly notify: () => void;
  readonly close: () => void;
}

const NOOP_CHANNEL: LibraryChannel = {
  notify: () => {},
  close: () => {}
};

export const openLibraryChannel = (onChange: () => void): LibraryChannel => {
  if (typeof BroadcastChannel !== 'function') return NOOP_CHANNEL;
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => onChange();
    return {
      notify: () => {
        try {
          channel.postMessage('changed');
        } catch {
          return;
        }
      },
      close: () => {
        try {
          channel.close();
        } catch {
          return;
        }
      }
    };
  } catch {
    return NOOP_CHANNEL;
  }
};
