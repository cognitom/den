plugins {
    id("com.android.application")
}

android {
    namespace = "io.github.cognitom.den"
    compileSdk = 35
    // Dockerfile の BUILD_TOOLS_VERSION と揃える
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "io.github.cognitom.den"
        minSdk = 30
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.5.0")
}
