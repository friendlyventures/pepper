{
  pkgs,
  src,
  version,
}:
pkgs.stdenv.mkDerivation {
  pname = "pepper";
  inherit version src;

  nativeBuildInputs = with pkgs; [
    autoPatchelfHook
    desktop-file-utils
    dpkg
    makeWrapper
    wrapGAppsHook3
  ];

  buildInputs = with pkgs; [
    alsa-lib
    at-spi2-atk
    at-spi2-core
    cairo
    cups
    dbus
    expat
    gdk-pixbuf
    glib
    gtk3
    libdrm
    libgbm
    libopus
    libpulseaudio
    libx11
    libxcb
    libxcomposite
    libxdamage
    libxext
    libxfixes
    libxkbcommon
    libxrandr
    libxscrnsaver
    libxtst
    nspr
    nss
    pango
    stdenv.cc.cc
  ];

  # Electron loads these at runtime, outside the ELF dependency list.
  runtimeDependencies = with pkgs; map lib.getLib [
    gtk3
    gtk4
    libappindicator
    libGL
    libnotify
    libpulseaudio
    libsecret
    libxkbfile
    libxshmfence
    pciutils
    pipewire
    speechd-minimal
    systemdLibs
    vulkan-loader
    wayland
  ];

  dontUnpack = true;
  dontBuild = true;
  dontStrip = true;
  dontWrapGApps = true;

  installPhase = ''
    runHook preInstall
    test "$(dpkg-deb -f "$src" Package)" = pepper-messenger
    test "$(dpkg-deb -f "$src" Architecture)" = amd64
    test "$(dpkg-deb -f "$src" Version)" = "$version"
    dpkg-deb --fsys-tarfile "$src" | tar -x --no-same-owner --no-same-permissions

    mkdir -p "$out/lib" "$out/bin"
    # NixOS uses the user-namespace sandbox, as in the AppImage.
    rm opt/Pepper/chrome-sandbox
    mv opt/Pepper "$out/lib/pepper"
    # The desktop lock monitor must never look up executables on the user's PATH.
    ln -s "${pkgs.glib.bin}/bin/gdbus" "$out/lib/pepper/resources/gdbus"
    mv usr/share "$out/share"
    desktop=$out/share/applications/com.friendlyventures.pepper.desktop
    substituteInPlace "$desktop" --replace-fail "Exec=pepper-messenger " "Exec=$out/bin/pepper-messenger "
    runHook postInstall
  '';

  # Keep the release resources beside the Electron executable.
  preFixup = ''
    makeWrapper "$out/lib/pepper/pepper" "$out/bin/pepper-messenger" \
      "''${gappsWrapperArgs[@]}" \
      --suffix PATH : "${pkgs.lib.makeBinPath [ pkgs.xdg-utils ]}"
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    desktop=$out/share/applications/com.friendlyventures.pepper.desktop
    desktop-file-validate "$desktop"
    grep -F "Exec=$out/bin/pepper-messenger" "$desktop"
    test -x "$out/bin/pepper-messenger"
    test -x "$out/lib/pepper/pepper"
    test -s "$out/lib/pepper/resources/app.asar"
    test -x "$out/lib/pepper/resources/gdbus"
    "$out/lib/pepper/resources/pepper-transport" </dev/null
    runHook postInstallCheck
  '';

  meta = {
    description = "Private conversations on your own server";
    homepage = "https://peppermessenger.com";
    license = pkgs.lib.licenses.asl20;
    platforms = [ "x86_64-linux" ];
    mainProgram = "pepper-messenger";
    sourceProvenance = [ pkgs.lib.sourceTypes.binaryNativeCode ];
  };
}
