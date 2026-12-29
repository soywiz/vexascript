export declare class RouterRequest { path: string }
export declare class HandlerContext { req: RouterRequest }
export declare function route(handle: (context: HandlerContext) => string): void
