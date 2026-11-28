// Faz 13: Android düşme algılama köprüsü → JS "onFall" olayı.
//
//  - Örnekleme ana (UI) iş parçacığında DEĞİL: ayrı `HandlerThread` ("konum-fall", THREAD_PRIORITY_BACKGROUND).
//    SensorManager olayları bu iş parçacığının Handler'ına gelir; FallDetector (O(1), ayırmasız) aynı iş parçacığında.
//  - İvmeölçer: mümkünse WAKE-UP sürümü + donanım toplu teslimi (maxReportLatency 2 sn): ekran kapalıyken CPU her
//    örnekte uyanmaz, sensör merkezi FIFO'yu doldurup topluca verir; zaman damgaları korunur (doğrulama penceresi
//    zaten ~2,6 sn). Jiroskop toplu teslim edilir; örnekler zaman sırasına `GyroTrack` ile oturtulur.
//  - JS'e yalnızca doğrulanmış aday gider (saniyede 50 olay köprüden geçmez).
//  - `stop` / OnDestroy: dinleyiciler kaydı silinir, iş parçacığı `quitSafely` ile kapanır (sızıntı yok).
// [Varsayım] Bu ortamda Android SDK yok: derlenmedi, cihazda doğrulanmalı.
package expo.modules.konumfall

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.os.SystemClock
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val G = 9.80665

/** Jiroskop büyüklükleri (zaman sıralı halka); t anındaki son değer. */
private class GyroTrack(private val cap: Int = 256) {
  private val t = DoubleArray(cap)
  private val m = DoubleArray(cap)
  private var head = 0
  private var size = 0
  var lastT = Double.NEGATIVE_INFINITY
    private set

  fun push(tt: Double, mag: Double) {
    if (tt <= lastT) return
    t[head] = tt; m[head] = mag; head = (head + 1) % cap; if (size < cap) size++; lastT = tt
  }

  fun magAt(tt: Double): Double {
    for (k in size - 1 downTo 0) {
      val i = (head - size + k + cap) % cap
      if (t[i] <= tt) return m[i]
    }
    return 0.0
  }

  fun clear() { head = 0; size = 0; lastT = Double.NEGATIVE_INFINITY }
}

class KonumFallModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private var thread: HandlerThread? = null
  private var handler: Handler? = null
  private val detector = FallDetector()
  private val gyro = GyroTrack()
  // Jiroskop gecikmesi için bekleyen ivme örnekleri (t, x, y, z) — sabit halka.
  private val pendCap = 512
  private val pend = DoubleArray(pendCap * 4)
  private var pendHead = 0
  private var pendSize = 0
  private var hasGyro = false
  private var running = false
  private var listener: SensorEventListener? = null

  override fun definition() = ModuleDefinition {
    Name("KonumFall")
    Events("onFall")

    Function("isAvailable") {
      val sm = context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
      sm?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) != null
    }

    Function("hasGyroscope") {
      val sm = context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
      sm?.getDefaultSensor(Sensor.TYPE_GYROSCOPE) != null
    }

    Function("configure") { thresholds: Map<String, Any?> ->
      val t = FallThresholds.from(thresholds)
      post { detector.configure(t) }
    }

    Function("suppressUntil") { untilMs: Double ->
      // JS duvar saati → sensör saati (elapsedRealtime) dönüşümü.
      val delta = untilMs - System.currentTimeMillis()
      val until = SystemClock.elapsedRealtimeNanos() / 1e6 + delta
      post { detector.suppressUntil(until) }
    }

    Function("start") { start() }
    Function("stop") { stop() }
    Function("isRunning") { running }

    OnDestroy { stop() }
  }

  private fun post(fn: () -> Unit) {
    val h = handler
    if (h != null) h.post(fn) else fn()
  }

  @Synchronized
  private fun start(): Boolean {
    if (running) return true
    val sm = context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager ?: return false
    val acc = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER, true) ?: sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return false
    val gyr = sm.getDefaultSensor(Sensor.TYPE_GYROSCOPE)
    hasGyro = gyr != null
    val th = HandlerThread("konum-fall", Process.THREAD_PRIORITY_BACKGROUND).also { it.start() }
    val h = Handler(th.looper)
    thread = th
    handler = h
    val periodUs = (1_000_000 / detector.th.sampleRateHz).toInt()
    val latencyUs = 2_000_000
    val l = object : SensorEventListener {
      override fun onSensorChanged(e: SensorEvent) {
        val t = e.timestamp / 1e6 // elapsedRealtime ms
        when (e.sensor.type) {
          Sensor.TYPE_GYROSCOPE -> {
            val v = e.values
            gyro.push(t, Math.sqrt((v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).toDouble()))
            drain(false)
          }
          Sensor.TYPE_ACCELEROMETER -> {
            enqueue(t, e.values[0] / G, e.values[1] / G, e.values[2] / G)
            drain(false)
          }
        }
      }

      override fun onAccuracyChanged(s: Sensor?, a: Int) = Unit
    }
    listener = l
    sm.registerListener(l, acc, periodUs, latencyUs, h)
    if (gyr != null) sm.registerListener(l, gyr, periodUs, latencyUs, h)
    running = true
    return true
  }

  @Synchronized
  private fun stop() {
    if (!running) return
    running = false
    val sm = context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
    listener?.let { sm?.unregisterListener(it) }
    listener = null
    val th = thread
    handler?.post {
      detector.reset(); gyro.clear(); pendHead = 0; pendSize = 0
    }
    th?.quitSafely()
    thread = null
    handler = null
  }

  private fun enqueue(t: Double, x: Double, y: Double, z: Double) {
    if (pendSize == pendCap) { // taşma: en eskiyi işle
      drain(true, 1)
    }
    val i = ((pendHead + pendSize) % pendCap) * 4
    pend[i] = t; pend[i + 1] = x; pend[i + 2] = y; pend[i + 3] = z
    pendSize++
  }

  /** Jiroskop zamanına yetişmiş (ya da 300 ms'den eski) ivme örneklerini sırayla dedektöre verir. */
  private fun drain(force: Boolean, maxN: Int = Int.MAX_VALUE) {
    val now = SystemClock.elapsedRealtimeNanos() / 1e6
    var n = 0
    while (pendSize > 0 && n < maxN) {
      val i = pendHead * 4
      val t = pend[i]
      if (!force && hasGyro && t > gyro.lastT && now - t < 300.0) break
      val gm = if (hasGyro) gyro.magAt(t) else 0.0
      val c = detector.push(t, pend[i + 1], pend[i + 2], pend[i + 3], gm, 0.0, 0.0)
      pendHead = (pendHead + 1) % pendCap
      pendSize--
      n++
      if (c != null) emit(c, now)
    }
  }

  private fun emit(c: FallCandidate, nowElapsed: Double) {
    val wall = System.currentTimeMillis().toDouble()
    val toWall = { t: Double -> wall - (nowElapsed - t) }
    sendEvent(
      "onFall",
      mapOf(
        "impact_at" to toWall(c.impactAt),
        "at" to toWall(c.at),
        "peak_g" to c.peakG,
        "peak_gyro" to c.peakGyro,
        "free_fall_ms" to c.freeFallMs,
        "orientation_change_deg" to c.orientationChangeDeg,
        "source" to "android",
      ),
    )
  }
}
