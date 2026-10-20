require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'Dectog'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = package['author']
  s.homepage       = package['homepage']
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: package['repository'] }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  # DectogModule.swift, and Shared/: the reads every DecTog SDK shares as source.
  s.source_files = '*.swift', 'Shared/*.swift'
  # Apple Search Ads attribution token; guarded by canImport and #available.
  s.weak_frameworks = 'AdServices'
  # The privacy manifest, as a resource bundle so it lands in the host app.
  s.resource_bundles = { 'DectogPrivacy' => ['PrivacyInfo.xcprivacy'] }
end
