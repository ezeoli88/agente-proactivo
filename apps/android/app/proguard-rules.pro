# Keep @JavascriptInterface bridge methods invoked from the embedded WebView
-keepattributes *Annotation*
-keepclassmembers class com.agenteproactivo.app.MainActivity$AndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.agenteproactivo.app.MainActivity$AndroidBridge { *; }
