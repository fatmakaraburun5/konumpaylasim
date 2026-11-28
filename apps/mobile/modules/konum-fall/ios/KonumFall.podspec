# Faz 13: düşme algılama (CMMotionManager, arka plan OperationQueue) köprüsü (yerel Expo modülü, modules/konum-fall).
# [Varsayım] Bu ortamda Xcode yok: pod derlenmedi; ilk development build'de doğrulanmalı.
Pod::Spec.new do |s|
  s.name           = 'KonumFall'
  s.version        = '0.1.0'
  s.summary        = 'Konum: düşme / sert darbe algılama (CoreMotion) köprüsü'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Konum'
  s.homepage       = 'https://example.com/konum'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'CoreMotion'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
