// swift-tools-version: 5.9
import PackageDescription

// For Expo apps that build iOS with Swift Package Manager (new apps from Expo SDK 59 on).
// CocoaPods reads ios/Adto.podspec instead: change both together (test/swiftPackage.test.ts).
// Expo's SwiftPM plugin copies these targets into the app and adds ExpoModulesCore itself, so
// it is not a dependency here and this package does not build on its own.
let package = Package(
  name: "react-native-adto",
  platforms: [.iOS("16.4")],
  products: [
    .library(name: "Adto", targets: ["Adto"])
  ],
  targets: [
    .target(
      name: "Adto",
      path: "ios",
      exclude: ["Adto.podspec"],
      // .copy, not .process: Apple looks for the privacy manifest by its exact name.
      resources: [.copy("PrivacyInfo.xcprivacy")],
      // Apple Search Ads attribution token. Every iOS version from 16.4 on has the framework,
      // so it needs no weak linking.
      linkerSettings: [.linkedFramework("AdServices")]
    )
  ]
)
