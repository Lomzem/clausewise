declare global {
  interface Window {
    clausewiseEarly?: {
      readonly choice: 'paste' | 'link' | 'file' | undefined;
      readonly pasted: Promise<string> | undefined;
      readonly stop: () => void;
      readonly resume: boolean;
    };
  }
}

export {};
