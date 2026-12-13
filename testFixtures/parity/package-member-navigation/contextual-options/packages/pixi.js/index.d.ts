export interface ApplicationOptions {
  width?: number;
  height?: number;
  resolution?: number;
  antialias?: boolean;
}

export class Application {
  init(options: Partial<ApplicationOptions>): Promise<void>;
}