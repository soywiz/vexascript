// The provider can be cancelled while the server is still scanning the workspace.
function referenceProgress(window) {
  return async (document, position, options, token, next) => {
    let message;
    const timer = setTimeout(() => {
      if (!token.isCancellationRequested) {
        message = window.setStatusBarMessage("$(sync~spin) VexaScript — Searching for references…");
      }
    }, 500);
    const clear = () => {
      clearTimeout(timer);
      message?.dispose();
      message = undefined;
    };
    const subscription = token.onCancellationRequested(clear);
    try {
      return await next(document, position, options, token);
    } finally {
      subscription.dispose();
      clear();
    }
  };
}

module.exports = { referenceProgress };
