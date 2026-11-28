// Faz 13: iOS düşme algılama köprüsü → JS "onFall" olayı.
//
//  - CMMotionManager.startDeviceMotionUpdates(to: queue): örnekler ana iş parçacığında DEĞİL, seri arka plan
//    OperationQueue'da (maxConcurrentOperationCount = 1, qualityOfService .utility). Dedektör (core
//    `fallDetection.ts`'in birebir karşılığı, aşağıda) aynı kuyrukta çalışır: kilit gerekmez.
//  - Toplam ivme = userAcceleration + gravity (g); açısal hız rotationRate (rad/s). 50 Hz.
//  - Arka plan: uygulama konum paylaşımı nedeniyle arka planda çalışırken (UIBackgroundModes location) güncellemeler
//    sürer; uygulama askıya alınırsa durur (iOS kısıtı, bkz. docs/PHASE13.md).
//  - `stop` / OnDestroy: güncellemeler durur, kuyruk boşaltılır.
// [Varsayım] Bu ortamda Xcode yok: derlenmedi, cihazda doğrulanmalı.
import CoreMotion
import ExpoModulesCore

struct FallThresholds {
  var sampleRateHz = 50.0
  var freeFallG = 0.55
  var freeFallMinMs = 80.0
  var freeFallMaxMs = 1500.0
  var impactWindowMs = 600.0
  var impactG = 2.8
  var hardImpactG = 6.0
  var impactMinSamples = 2
  var gyroSpikeRadS = 4.0
  var gyroWindowMs = 250.0
  var dropPureG = 0.15
  var dropPulseMaxMs = 60.0
  var settleMs = 600.0
  var verifyMs = 2000.0
  var stillAccelTolG = 0.3
  var stillGyroRadS = 1.0
  var stillFraction = 0.8
  var orientationChangeDeg = 30.0
  var cooldownMs = 30000.0

  /** JS'den gelen sözlük; eksik / sınır dışı alan varsayılana düşer (sınırlar core `validateFallThresholds`). */
  static func from(_ m: [String: Any]) -> FallThresholds {
    var t = FallThresholds()
    func n(_ k: String, _ def: Double, _ lo: Double, _ hi: Double) -> Double {
      guard let v = (m[k] as? NSNumber)?.doubleValue, v.isFinite, v >= lo, v <= hi else { return def }
      return v
    }
    t.sampleRateHz = n("sampleRateHz", t.sampleRateHz, 20, 200)
    t.freeFallG = n("freeFallG", t.freeFallG, 0.1, 0.9)
    t.freeFallMinMs = n("freeFallMinMs", t.freeFallMinMs, 40, 1000)
    t.freeFallMaxMs = n("freeFallMaxMs", t.freeFallMaxMs, 200, 5000)
    t.impactWindowMs = n("impactWindowMs", t.impactWindowMs, 100, 2000)
    t.impactG = n("impactG", t.impactG, 1.5, 10)
    t.hardImpactG = n("hardImpactG", t.hardImpactG, 2, 16)
    t.impactMinSamples = Int(n("impactMinSamples", Double(t.impactMinSamples), 1, 10))
    t.gyroSpikeRadS = n("gyroSpikeRadS", t.gyroSpikeRadS, 0.5, 20)
    t.gyroWindowMs = n("gyroWindowMs", t.gyroWindowMs, 50, 1000)
    t.dropPureG = n("dropPureG", t.dropPureG, 0, 0.5)
    t.dropPulseMaxMs = n("dropPulseMaxMs", t.dropPulseMaxMs, 0, 200)
    t.settleMs = n("settleMs", t.settleMs, 0, 3000)
    t.verifyMs = n("verifyMs", t.verifyMs, 500, 10000)
    t.stillAccelTolG = n("stillAccelTolG", t.stillAccelTolG, 0.05, 1)
    t.stillGyroRadS = n("stillGyroRadS", t.stillGyroRadS, 0.1, 5)
    t.stillFraction = n("stillFraction", t.stillFraction, 0.5, 1)
    t.orientationChangeDeg = n("orientationChangeDeg", t.orientationChangeDeg, 0, 180)
    t.cooldownMs = n("cooldownMs", t.cooldownMs, 5000, 600000)
    return t
  }
}

/** Sabit kapasiteli halka tampon (ContiguousArray; ekleme O(1)). */
struct SensorRing {
  let capacity: Int
  private var t: ContiguousArray<Double>
  private var ax: ContiguousArray<Double>
  private var ay: ContiguousArray<Double>
  private var az: ContiguousArray<Double>
  private var gm: ContiguousArray<Double>
  private var head = 0
  private(set) var size = 0

  init(capacity: Int) {
    self.capacity = capacity
    t = ContiguousArray(repeating: 0, count: capacity)
    ax = t; ay = t; az = t; gm = t
  }

  mutating func push(_ tt: Double, _ x: Double, _ y: Double, _ z: Double, _ g: Double) {
    t[head] = tt; ax[head] = x; ay[head] = y; az[head] = z; gm[head] = g
    head = (head + 1) % capacity
    if size < capacity { size += 1 }
  }

  mutating func clear() { head = 0; size = 0 }

  private func idx(_ k: Int) -> Int { (head - size + k + capacity) % capacity }

  func maxGyro(_ from: Double, _ to: Double) -> Double {
    var m = 0.0
    var k = size - 1
    while k >= 0 {
      let i = idx(k)
      if t[i] < from { break }
      if t[i] <= to && gm[i] > m { m = gm[i] }
      k -= 1
    }
    return m
  }

  func meanAccel(_ from: Double, _ to: Double) -> (Double, Double, Double)? {
    var n = 0.0, sx = 0.0, sy = 0.0, sz = 0.0
    var k = size - 1
    while k >= 0 {
      let i = idx(k)
      if t[i] < from { break }
      if t[i] <= to { sx += ax[i]; sy += ay[i]; sz += az[i]; n += 1 }
      k -= 1
    }
    return n == 0 ? nil : (sx / n, sy / n, sz / n)
  }
}

struct FallCandidate {
  let impactAt: Double, at: Double, peakG: Double, peakGyro: Double, freeFallMs: Double
  let orientationChangeDeg: Double?
}

/** core `FallDetector`'ın birebir karşılığı. */
final class FallDetector {
  private enum Stage { case idle, freeFall, awaitImpact, impact, verify, cooldown }
  private(set) var th: FallThresholds
  private var ring: SensorRing
  private var stage = Stage.idle
  private var lastT = -Double.infinity
  private var ffStart = 0.0, ffEnd = 0.0, ffMin = 1.0
  private var impStart = 0.0, impEnd = 0.0, above = 0, peakG = 0.0, peakAt = 0.0, hadFreeFall = false
  private var verifyFrom = 0.0, verifyTo = 0.0, stillN = 0, totalN = 0
  private var peakGyro = 0.0, gyroUntil = 0.0, cooldownUntil = 0.0
  private var pre: (Double, Double, Double)?

  init(_ t: FallThresholds = FallThresholds()) {
    th = t
    ring = SensorRing(capacity: Int((t.sampleRateHz * 3.2).rounded(.up)))
  }

  func configure(_ t: FallThresholds) {
    th = t
    ring = SensorRing(capacity: Int((t.sampleRateHz * 3.2).rounded(.up)))
    reset()
  }

  func reset() { stage = .idle; ring.clear(); lastT = -Double.infinity; cooldownUntil = 0 }

  func suppress(until t: Double) { cooldownUntil = max(cooldownUntil, t); stage = .cooldown }

  func push(_ t: Double, _ ax: Double, _ ay: Double, _ az: Double, _ gx: Double, _ gy: Double, _ gz: Double) -> FallCandidate? {
    guard t.isFinite, ax.isFinite, ay.isFinite, az.isFinite, t > lastT else { return nil }
    if t - lastT > 1000 {
      ring.clear()
      if stage != .cooldown { stage = .idle }
    }
    lastT = t
    let am = (ax * ax + ay * ay + az * az).squareRoot()
    let gm = (gx.isFinite && gy.isFinite && gz.isFinite) ? (gx * gx + gy * gy + gz * gz).squareRoot() : 0
    ring.push(t, ax, ay, az, gm)

    if stage == .cooldown {
      if t < cooldownUntil { return nil }
      stage = .idle
    }
    switch stage {
    case .idle:
      if am < th.freeFallG {
        stage = .freeFall; ffStart = t; ffMin = am; pre = ring.meanAccel(t - 600, t - 100)
      } else if am >= th.hardImpactG {
        pre = ring.meanAccel(t - 700, t - 200); beginImpact(t, am, false)
      }
    case .freeFall:
      if am < th.freeFallG {
        if am < ffMin { ffMin = am }
        if t - ffStart > th.freeFallMaxMs { reject(t, early: true) }
        return nil
      }
      ffEnd = t
      if ffEnd - ffStart < th.freeFallMinMs {
        stage = .idle
        if am >= th.hardImpactG { beginImpact(t, am, false) }
        return nil
      }
      stage = .awaitImpact
      if am >= th.impactG { beginImpact(t, am, true) }
    case .awaitImpact:
      if am >= th.impactG { beginImpact(t, am, true) } else if t - ffEnd > th.impactWindowMs { reject(t, early: true) }
    case .impact:
      let thr = hadFreeFall ? th.impactG : th.hardImpactG * 0.5
      if am >= thr {
        above += 1; impEnd = t
        if am > peakG { peakG = am; peakAt = t }
        return nil
      }
      if above < th.impactMinSamples {
        stage = hadFreeFall ? .awaitImpact : .idle
        if hadFreeFall && t - ffEnd > th.impactWindowMs { reject(t, early: true) }
        return nil
      }
      let pulseMs = impEnd - impStart + 1000 / th.sampleRateHz
      if hadFreeFall && ffMin < th.dropPureG && pulseMs < th.dropPulseMaxMs { reject(t, early: false); return nil }
      stage = .verify
      gyroUntil = peakAt + th.gyroWindowMs
      peakGyro = ring.maxGyro(peakAt - th.gyroWindowMs, peakAt + th.gyroWindowMs)
      verifyFrom = impEnd + th.settleMs
      verifyTo = verifyFrom + th.verifyMs
      stillN = 0; totalN = 0
    case .verify:
      if t <= gyroUntil && gm > peakGyro { peakGyro = gm }
      if t < verifyFrom { return nil }
      if t > gyroUntil && peakGyro < th.gyroSpikeRadS { reject(t, early: false); return nil }
      totalN += 1
      if abs(am - 1) < th.stillAccelTolG && gm < th.stillGyroRadS { stillN += 1 }
      if t < verifyTo { return nil }
      if totalN == 0 || Double(stillN) / Double(totalN) < th.stillFraction { reject(t, early: false); return nil }
      var orient: Double?
      if let p = pre, let q = ring.meanAccel(verifyFrom, verifyTo) { orient = angleDeg(p, q) }
      if peakG < th.hardImpactG, let o = orient, o < th.orientationChangeDeg { reject(t, early: false); return nil }
      stage = .cooldown
      cooldownUntil = t + th.cooldownMs
      return FallCandidate(impactAt: peakAt, at: t, peakG: peakG, peakGyro: peakGyro, freeFallMs: hadFreeFall ? ffEnd - ffStart : 0, orientationChangeDeg: orient)
    case .cooldown:
      break
    }
    return nil
  }

  private func beginImpact(_ t: Double, _ am: Double, _ ff: Bool) {
    stage = .impact; hadFreeFall = ff; impStart = t; impEnd = t; above = 1; peakG = am; peakAt = t
    if !ff { ffMin = 1 }
  }

  private func reject(_ t: Double, early: Bool) {
    if early { stage = .idle } else { stage = .cooldown; cooldownUntil = t + min(th.cooldownMs, 5000) }
  }

  private func angleDeg(_ a: (Double, Double, Double), _ b: (Double, Double, Double)) -> Double? {
    let na = (a.0 * a.0 + a.1 * a.1 + a.2 * a.2).squareRoot()
    let nb = (b.0 * b.0 + b.1 * b.1 + b.2 * b.2).squareRoot()
    if na < 0.3 || nb < 0.3 { return nil }
    let c = max(-1, min(1, (a.0 * b.0 + a.1 * b.1 + a.2 * b.2) / (na * nb)))
    return acos(c) * 180 / .pi
  }
}

public class KonumFallModule: Module {
  private let motion = CMMotionManager()
  private let queue: OperationQueue = {
    let q = OperationQueue()
    q.name = "konum-fall"
    q.maxConcurrentOperationCount = 1
    q.qualityOfService = .utility
    return q
  }()
  private let detector = FallDetector()
  private var running = false

  public func definition() -> ModuleDefinition {
    Name("KonumFall")
    Events("onFall")

    Function("isAvailable") { () -> Bool in self.motion.isDeviceMotionAvailable }
    Function("hasGyroscope") { () -> Bool in self.motion.isGyroAvailable }

    Function("configure") { (m: [String: Any]) in
      let t = FallThresholds.from(m)
      self.queue.addOperation { self.detector.configure(t) }
    }

    Function("suppressUntil") { (untilMs: Double) in
      // JS duvar saati → CoreMotion saati (systemUptime, sn).
      let until = (ProcessInfo.processInfo.systemUptime + (untilMs / 1000 - Date().timeIntervalSince1970)) * 1000
      self.queue.addOperation { self.detector.suppress(until: until) }
    }

    Function("start") { () -> Bool in self.start() }
    Function("stop") { self.stop() }
    Function("isRunning") { () -> Bool in self.running }

    OnDestroy { self.stop() }
  }

  private func start() -> Bool {
    if running { return true }
    guard motion.isDeviceMotionAvailable else { return false }
    motion.deviceMotionUpdateInterval = 1 / detector.th.sampleRateHz
    motion.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: queue) { [weak self] dm, _ in
      guard let self, let dm else { return }
      let a = dm.userAcceleration, g = dm.gravity, r = dm.rotationRate
      let tMs = dm.timestamp * 1000
      if let c = self.detector.push(tMs, a.x + g.x, a.y + g.y, a.z + g.z, r.x, r.y, r.z) { self.emit(c) }
    }
    running = true
    return true
  }

  private func stop() {
    guard running else { return }
    running = false
    motion.stopDeviceMotionUpdates()
    queue.cancelAllOperations()
    queue.addOperation { self.detector.reset() }
  }

  private func emit(_ c: FallCandidate) {
    let nowUp = ProcessInfo.processInfo.systemUptime * 1000
    let wall = Date().timeIntervalSince1970 * 1000
    let toWall = { (t: Double) in wall - (nowUp - t) }
    var payload: [String: Any] = [
      "impact_at": toWall(c.impactAt),
      "at": toWall(c.at),
      "peak_g": c.peakG,
      "peak_gyro": c.peakGyro,
      "free_fall_ms": c.freeFallMs,
      "source": "ios",
    ]
    payload["orientation_change_deg"] = c.orientationChangeDeg ?? NSNull()
    sendEvent("onFall", payload)
  }
}
