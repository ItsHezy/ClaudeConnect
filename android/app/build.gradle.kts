import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "me.hezy.connect"
    compileSdk = 35

    defaultConfig {
        applicationId = "me.hezy.connect"
        minSdk = 26
        targetSdk = 35
        versionCode = 24
        versionName = "3.3.0"
        // Most people have no server on the web. Whoever has one types its address once.
        buildConfigField("String", "SERVER_URL", "\"\"")
        buildConfigField("String", "PROJECT", "\"https://github.com/ItsHezy/ClaudeConnect\"")
        buildConfigField("int", "PC_PORT", "47800")
        buildConfigField("boolean", "ALLOW_HTTP", "false")
    }

    signingConfigs {
        if (keystoreProps.getProperty("storeFile") != null) {
            create("release") {
                storeFile = rootProject.file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
        debug {
            applicationIdSuffix = ".debug"
            // The emulator reaches the PC's dev server on this address.
            buildConfigField("String", "SERVER_URL", "\"http://10.0.2.2:8787\"")
            buildConfigField("int", "PC_PORT", "47810")
            buildConfigField("boolean", "ALLOW_HTTP", "true")
        }
        // The shrunk release code against the local dev server, to test what R8 did.
        create("qa") {
            initWith(getByName("release"))
            matchingFallbacks += "release"
            applicationIdSuffix = ".qa"
            buildConfigField("String", "SERVER_URL", "\"http://10.0.2.2:8787\"")
            buildConfigField("int", "PC_PORT", "47810")
            buildConfigField("boolean", "ALLOW_HTTP", "true")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "/META-INF/*.version")
    }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.05.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    // Web Push through Google Play services, without a Firebase project.
    // The distributor must be 3.1.0 or newer: current Play services ignore how 3.0.0 registers.
    implementation("org.unifiedpush.android:connector:3.0.10")
    implementation("org.unifiedpush.android:embedded-fcm-distributor:3.1.0")
}
