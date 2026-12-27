import { AppRegistry, Platform } from 'react-native';

// Android starts the JS bundle without mounting the router or any React
// components when someone replies with the app closed.
if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask('PepperReply', () => async reply => {
    const { finishReply } = await import('./pushProvider');
    let accepted = false;
    try {
      const { submitBackgroundReply } = await import('./push.native');
      accepted = await submitBackgroundReply(reply);
    } finally {
      await finishReply(reply.id, accepted);
    }
  });
}
