import type { ForgeConfig } from "@electron-forge/shared-types";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    icon: "assets/icon",
    name: "Neo",
    executableName: "neo",
    extraResource: ["native/Neo.WinCore/bin/Release/net8.0", "stt/worker", "tts/kokoro-worker", "vad/silero-worker"],
    ignore: [
      /^\/\.env(?:\..*)?$/, /^\/(?:\.git|\.github|\.cursor|\.venv-local|artifacts|docs|scripts)(?:$|\/)/,
      /^\/native(?:$|\/)/, /^\/stt\/worker(?:$|\/)/, /^\/tts\/kokoro-worker(?:$|\/)/, /^\/vad\/silero-worker(?:$|\/)/,
      /^\/src\/.*\.(?:ts|tsx|map)$/, /^\/dist\/.*(?:\.d\.ts|\.d\.ts\.map|\.js\.map)$/, /^\/.*\.(?:log|md)$/, /^\/(?:eslint\.config\.js|forge\.config\.ts|tsconfig\.json|package-lock\.json)$/, /^\/node_modules\/\.package-lock\.json$/,
    ],
  },
  makers: [
    new MakerSquirrel({
      name: "Neo",
      setupExe: "Neo-Setup.exe",
      setupIcon: "assets/icon.ico",
      noMsi: true,
    }),
    new MakerZIP({}, ["win32"]),
  ],
  plugins: [
    {
      name: "@electron-forge/plugin-auto-unpack-natives",
      config: {},
    },
  ],
};

export default config;