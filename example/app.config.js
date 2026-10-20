// The example's Expo config. Set your account in the environment (or in a
// .env file, which Expo loads): DECTOG_USERNAME and DECTOG_SCHEME for the
// native setup the plugin writes, EXPO_PUBLIC_DECTOG_* for the app itself.
const username = process.env.DECTOG_USERNAME || 'demo';
const scheme = process.env.DECTOG_SCHEME || 'dectogexample';

module.exports = {
  expo: {
    name: 'DecTog Example',
    slug: 'dectog-example',
    version: '1.0.0',
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'light',
    scheme,
    ios: { supportsTablet: true, bundleIdentifier: 'app.dectog.example' },
    android: {
      package: 'app.dectog.example',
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
          rootDomain: process.env.DECTOG_LINK_ROOT_DOMAIN || 'dectog.com',
          scheme,
          ...(process.env.DECTOG_LINK_DOMAIN ? { linkDomains: [process.env.DECTOG_LINK_DOMAIN] } : {}),
        },
      ],
    ],
  },
};
