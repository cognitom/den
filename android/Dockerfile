# APK を作るだけのイメージ。リポジトリはマウントせず、COPY して作り、出力を取り出す。
#   docker build -o android/out android
# android/out/debug.keystore があれば、それで署名する（なければ作って android/out/ に出す）。
# 鍵が替わると assetlinks.json（den.env の DEN_ANDROID_CERTS）と合わなくなるので、android/out/ は消さない。
FROM eclipse-temurin:17-jdk-jammy AS build

ARG CMDLINE_TOOLS_VERSION=11076708
ARG ANDROID_PLATFORM=android-35
# app/build.gradle.kts の buildToolsVersion と揃える
ARG BUILD_TOOLS_VERSION=35.0.0
ARG GRADLE_VERSION=8.11.1

ENV ANDROID_HOME=/opt/android-sdk
ENV PATH=$PATH:/opt/gradle/bin:$ANDROID_HOME/cmdline-tools/latest/bin
ENV GRADLE_USER_HOME=/gradle-cache
ENV ANDROID_USER_HOME=/android-user

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl unzip \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL -o /tmp/tools.zip "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_VERSION}_latest.zip" \
 && mkdir -p "$ANDROID_HOME/cmdline-tools" \
 && unzip -q /tmp/tools.zip -d "$ANDROID_HOME/cmdline-tools" \
 && mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest" \
 && rm /tmp/tools.zip \
 && yes | sdkmanager --licenses > /dev/null \
 && sdkmanager "platforms;${ANDROID_PLATFORM}" "build-tools;${BUILD_TOOLS_VERSION}"

RUN curl -fsSL -o /tmp/gradle.zip "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip" \
 && unzip -q /tmp/gradle.zip -d /opt \
 && mv "/opt/gradle-${GRADLE_VERSION}" /opt/gradle \
 && rm /tmp/gradle.zip

WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/gradle-cache \
    mkdir -p "$ANDROID_USER_HOME" /out \
 && if [ -f out/debug.keystore ]; then cp out/debug.keystore "$ANDROID_USER_HOME/"; fi \
 && gradle --no-daemon -q :app:assembleDebug \
 && cp app/build/outputs/apk/debug/app-debug.apk /out/den.apk \
 && cp "$ANDROID_USER_HOME/debug.keystore" /out/ \
 && keytool -list -v -keystore /out/debug.keystore -storepass android -alias androiddebugkey \
    | sed -n 's/^.*SHA256: //p' > /out/sha256.txt

FROM scratch
COPY --from=build /out/ /
