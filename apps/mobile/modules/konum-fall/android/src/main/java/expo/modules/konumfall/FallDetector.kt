// Faz 13: core `fallDetection.ts` FallDetector'ın birebir Kotlin karşılığı (aynı aşamalar, aynı eşik adları).
// Eşikler JS'den `configure` ile gelir (core FALL_THRESHOLDS); burada varsayılanlar yalnızca yedek.
// Her örnek O(1), örnek başına nesne ayırma yok (DoubleArray halka tampon). Tek iş parçacığından çağrılır
// (KonumFallModule'ün HandlerThread'i): kilit gerekmez.
// [Varsayım] Bu ortamda Android SDK yok: derlenmedi; ilk development build'de doğrulanmalı.
package expo.modules.konumfall

import kotlin.math.acos
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

data class FallThresholds(
  val sampleRateHz: Double = 50.0,
  val freeFallG: Double = 0.55,
  val freeFallMinMs: Double = 80.0,
  val freeFallMaxMs: Double = 1500.0,
  val impactWindowMs: Double = 600.0,
  val impactG: Double = 2.8,
  val hardImpactG: Double = 6.0,
  val impactMinSamples: Int = 2,
  val gyroSpikeRadS: Double = 4.0,
  val gyroWindowMs: Double = 250.0,
  val dropPureG: Double = 0.15,
  val dropPulseMaxMs: Double = 60.0,
  val settleMs: Double = 600.0,
  val verifyMs: Double = 2000.0,
  val stillAccelTolG: Double = 0.3,
  val stillGyroRadS: Double = 1.0,
  val stillFraction: Double = 0.8,
  val orientationChangeDeg: Double = 30.0,
  val cooldownMs: Double = 30000.0,
) {
  companion object {
    /** JS'den gelen harita; eksik / geçersiz alan varsayılana düşer (sınırlar core `validateFallThresholds`). */
    fun from(m: Map<String, Any?>): FallThresholds {
      val d = FallThresholds()
      fun n(k: String, def: Double, lo: Double, hi: Double): Double {
        val v = (m[k] as? Number)?.toDouble() ?: return def
        return if (v.isFinite() && v >= lo && v <= hi) v else def
      }
      return FallThresholds(
        sampleRateHz = n("sampleRateHz", d.sampleRateHz, 20.0, 200.0),
        freeFallG = n("freeFallG", d.freeFallG, 0.1, 0.9),
        freeFallMinMs = n("freeFallMinMs", d.freeFallMinMs, 40.0, 1000.0),
        freeFallMaxMs = n("freeFallMaxMs", d.freeFallMaxMs, 200.0, 5000.0),
        impactWindowMs = n("impactWindowMs", d.impactWindowMs, 100.0, 2000.0),
        impactG = n("impactG", d.impactG, 1.5, 10.0),
        hardImpactG = n("hardImpactG", d.hardImpactG, 2.0, 16.0),
        impactMinSamples = n("impactMinSamples", d.impactMinSamples.toDouble(), 1.0, 10.0).toInt(),
        gyroSpikeRadS = n("gyroSpikeRadS", d.gyroSpikeRadS, 0.5, 20.0),
        gyroWindowMs = n("gyroWindowMs", d.gyroWindowMs, 50.0, 1000.0),
        dropPureG = n("dropPureG", d.dropPureG, 0.0, 0.5),
        dropPulseMaxMs = n("dropPulseMaxMs", d.dropPulseMaxMs, 0.0, 200.0),
        settleMs = n("settleMs", d.settleMs, 0.0, 3000.0),
        verifyMs = n("verifyMs", d.verifyMs, 500.0, 10000.0),
        stillAccelTolG = n("stillAccelTolG", d.stillAccelTolG, 0.05, 1.0),
        stillGyroRadS = n("stillGyroRadS", d.stillGyroRadS, 0.1, 5.0),
        stillFraction = n("stillFraction", d.stillFraction, 0.5, 1.0),
        orientationChangeDeg = n("orientationChangeDeg", d.orientationChangeDeg, 0.0, 180.0),
        cooldownMs = n("cooldownMs", d.cooldownMs, 5000.0, 600000.0),
      )
    }
  }
}

/** Sabit kapasiteli halka tampon: t, ax, ay, az, |a|, |ω|. */
class SensorRing(val capacity: Int) {
  private val t = DoubleArray(capacity)
  private val ax = DoubleArray(capacity)
  private val ay = DoubleArray(capacity)
  private val az = DoubleArray(capacity)
  private val gm = DoubleArray(capacity)
  private var head = 0
  var size = 0
    private set

  fun push(tt: Double, x: Double, y: Double, z: Double, g: Double) {
    t[head] = tt; ax[head] = x; ay[head] = y; az[head] = z; gm[head] = g
    head = (head + 1) % capacity
    if (size < capacity) size++
  }

  fun clear() { head = 0; size = 0 }

  private fun idx(k: Int) = (head - size + k + capacity) % capacity

  fun maxGyro(from: Double, to: Double): Double {
    var m = 0.0
    for (k in size - 1 downTo 0) {
      val i = idx(k)
      if (t[i] < from) break
      if (t[i] <= to && gm[i] > m) m = gm[i]
    }
    return m
  }

  /** Ortalama ivme vektörünü `out`a yazar; örnek yoksa false. */
  fun meanAccel(from: Double, to: Double, out: DoubleArray): Boolean {
    var n = 0; var sx = 0.0; var sy = 0.0; var sz = 0.0
    for (k in size - 1 downTo 0) {
      val i = idx(k)
      if (t[i] < from) break
      if (t[i] > to) continue
      sx += ax[i]; sy += ay[i]; sz += az[i]; n++
    }
    if (n == 0) return false
    out[0] = sx / n; out[1] = sy / n; out[2] = sz / n
    return true
  }
}

class FallCandidate(
  val impactAt: Double,
  val at: Double,
  val peakG: Double,
  val peakGyro: Double,
  val freeFallMs: Double,
  val orientationChangeDeg: Double?,
)

class FallDetector(var th: FallThresholds = FallThresholds()) {
  private enum class Stage { IDLE, FREE_FALL, AWAIT_IMPACT, IMPACT, VERIFY, COOLDOWN }

  private var ring = SensorRing(ceil(th.sampleRateHz * 3.2).toInt())
  private var stage = Stage.IDLE
  private var lastT = Double.NEGATIVE_INFINITY
  private var ffStart = 0.0; private var ffEnd = 0.0; private var ffMin = 1.0
  private var impStart = 0.0; private var impEnd = 0.0; private var above = 0
  private var peakG = 0.0; private var peakAt = 0.0; private var hadFreeFall = false
  private var verifyFrom = 0.0; private var verifyTo = 0.0; private var stillN = 0; private var totalN = 0
  private var peakGyro = 0.0; private var gyroUntil = 0.0; private var cooldownUntil = 0.0
  private val pre = DoubleArray(3); private val post = DoubleArray(3); private var hasPre = false

  fun configure(t: FallThresholds) {
    th = t
    ring = SensorRing(ceil(t.sampleRateHz * 3.2).toInt())
    reset()
  }

  fun reset() {
    stage = Stage.IDLE; ring.clear(); lastT = Double.NEGATIVE_INFINITY; cooldownUntil = 0.0
  }

  fun suppressUntil(t: Double) {
    cooldownUntil = max(cooldownUntil, t); stage = Stage.COOLDOWN
  }

  /** a* g biriminde (yerçekimi dahil), g* rad/s. Aday yoksa null. */
  fun push(t: Double, ax: Double, ay: Double, az: Double, gx: Double, gy: Double, gz: Double): FallCandidate? {
    if (!t.isFinite() || !ax.isFinite() || !ay.isFinite() || !az.isFinite()) return null
    if (t <= lastT) return null
    if (t - lastT > 1000.0) {
      ring.clear()
      if (stage != Stage.COOLDOWN) stage = Stage.IDLE
    }
    lastT = t
    val am = sqrt(ax * ax + ay * ay + az * az)
    val gm = if (gx.isFinite() && gy.isFinite() && gz.isFinite()) sqrt(gx * gx + gy * gy + gz * gz) else 0.0
    ring.push(t, ax, ay, az, gm)

    if (stage == Stage.COOLDOWN) {
      if (t < cooldownUntil) return null
      stage = Stage.IDLE
    }
    when (stage) {
      Stage.IDLE -> {
        if (am < th.freeFallG) {
          stage = Stage.FREE_FALL; ffStart = t; ffMin = am
          hasPre = ring.meanAccel(t - 600, t - 100, pre)
        } else if (am >= th.hardImpactG) {
          hasPre = ring.meanAccel(t - 700, t - 200, pre)
          beginImpact(t, am, false)
        }
      }
      Stage.FREE_FALL -> {
        if (am < th.freeFallG) {
          if (am < ffMin) ffMin = am
          if (t - ffStart > th.freeFallMaxMs) reject(t, early = true)
          return null
        }
        ffEnd = t
        if (ffEnd - ffStart < th.freeFallMinMs) {
          stage = Stage.IDLE
          if (am >= th.hardImpactG) beginImpact(t, am, false)
          return null
        }
        stage = Stage.AWAIT_IMPACT
        if (am >= th.impactG) beginImpact(t, am, true)
      }
      Stage.AWAIT_IMPACT -> {
        if (am >= th.impactG) beginImpact(t, am, true)
        else if (t - ffEnd > th.impactWindowMs) reject(t, early = true)
      }
      Stage.IMPACT -> {
        val thr = if (hadFreeFall) th.impactG else th.hardImpactG * 0.5
        if (am >= thr) {
          above++; impEnd = t
          if (am > peakG) { peakG = am; peakAt = t }
          return null
        }
        if (above < th.impactMinSamples) {
          stage = if (hadFreeFall) Stage.AWAIT_IMPACT else Stage.IDLE
          if (hadFreeFall && t - ffEnd > th.impactWindowMs) reject(t, early = true)
          return null
        }
        val pulseMs = impEnd - impStart + 1000.0 / th.sampleRateHz
        if (hadFreeFall && ffMin < th.dropPureG && pulseMs < th.dropPulseMaxMs) { reject(t, early = false); return null }
        stage = Stage.VERIFY
        gyroUntil = peakAt + th.gyroWindowMs
        peakGyro = ring.maxGyro(peakAt - th.gyroWindowMs, peakAt + th.gyroWindowMs)
        verifyFrom = impEnd + th.settleMs
        verifyTo = verifyFrom + th.verifyMs
        stillN = 0; totalN = 0
      }
      Stage.VERIFY -> {
        if (t <= gyroUntil && gm > peakGyro) peakGyro = gm
        if (t < verifyFrom) return null
        if (t > gyroUntil && peakGyro < th.gyroSpikeRadS) { reject(t, early = false); return null }
        totalN++
        if (abs(am - 1.0) < th.stillAccelTolG && gm < th.stillGyroRadS) stillN++
        if (t < verifyTo) return null
        if (totalN == 0 || stillN.toDouble() / totalN < th.stillFraction) { reject(t, early = false); return null }
        var orient: Double? = null
        if (hasPre && ring.meanAccel(verifyFrom, verifyTo, post)) orient = angleDeg(pre, post)
        if (peakG < th.hardImpactG && orient != null && orient < th.orientationChangeDeg) { reject(t, early = false); return null }
        stage = Stage.COOLDOWN
        cooldownUntil = t + th.cooldownMs
        return FallCandidate(peakAt, t, peakG, peakGyro, if (hadFreeFall) ffEnd - ffStart else 0.0, orient)
      }
      Stage.COOLDOWN -> Unit
    }
    return null
  }

  private fun beginImpact(t: Double, am: Double, ff: Boolean) {
    stage = Stage.IMPACT; hadFreeFall = ff; impStart = t; impEnd = t; above = 1; peakG = am; peakAt = t
    if (!ff) ffMin = 1.0
  }

  private fun reject(t: Double, early: Boolean) {
    if (early) stage = Stage.IDLE
    else { stage = Stage.COOLDOWN; cooldownUntil = t + min(th.cooldownMs, 5000.0) }
  }

  private fun angleDeg(a: DoubleArray, b: DoubleArray): Double? {
    val na = sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
    val nb = sqrt(b[0] * b[0] + b[1] * b[1] + b[2] * b[2])
    if (na < 0.3 || nb < 0.3) return null
    val c = ((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (na * nb)).coerceIn(-1.0, 1.0)
    return Math.toDegrees(acos(c))
  }
}
