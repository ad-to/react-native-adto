// The example's Expo config. Set your account in the environment (or in a
// .env file, which Expo loads): ADTO_USERNAME and ADTO_SCHEME for the
// native setup the plugin writes, EXPO_PUBLIC_ADTO_* for the app itself.
const username = process.env.ADTO_USERNAME || 'demo';
const scheme = process.env.ADTO_SCHEME || 'adtoexample';

module.exports = {
  expo: {
    name: 'AdTo Example',
    slug: 'adto-example',
    version: '1.0.0',
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'light',
    scheme,
    ios: { supportsTablet: true, bundleIdentifier: 'app.adto.example' },
    android: {
      package: 'app.adto.example',
      adaptiveIcon: {
        backgroundColor: '#E6F4FE',
        foregroundImage: './assets/android-icon-foreground.png',
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
      },
      predictiveBackGestureEnabled: false,
    },
    web: { favicon: './assets/favicon.png' },
    plugins: [
      [
        '../app.plugin.js',
        {
          username,
          rootDomain: process.env.ADTO_LINK_ROOT_DOMAIN || 'adto.app',
          scheme,
          ...(process.env.ADTO_LINK_DOMAIN ? { linkDomains: [process.env.ADTO_LINK_DOMAIN] } : {}),
        },
      ],
    ],
  },
};
