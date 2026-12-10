# The settings page calls these through addJavascriptInterface
-keepclassmembers class app.hivo.max.SettingsPanel$SettingsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-dontwarn org.bouncycastle.**
