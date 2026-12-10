# Canon `.CR3` vs. USB-NVRAM Matrix & In-Camera Service Menus

Many camera bodies do **not** embed a lifetime shutter counter inside standard EXIF/MakerNote metadata. This reference covers the two most common non-standard readout paths:

1. **Canon EOS**: Which bodies embed a counter inside `.CR3` (`moov/uuid/CMT3`) vs. which bodies store it exclusively in mainboard NVRAM (requiring a USB PTP readout).
2. **OM System (Olympus) & Panasonic Lumix**: Hardware button sequences to unlock the hidden in-camera service menu (`MS` / `SHTCNT`) without a computer.

---

## 1. Canon EOS: `.CR3` File Readout vs. USB PTP NVRAM

Canon splits shutter-count storage across two architectures:

- **`.CR3` ISOBMFF (`moov/uuid/CMT3`)**: Newer DIGIC X mirrorless bodies embed a shutter actuation counter inside the `.CR3` Canon MakerNote (`CMT3` box inside the `uuid` `85c0b687-820f-11e0-8111-f4ce462b6a48` container). Note that on several bodies (such as the EOS R5 and EOS R6 Mark II), the file-embedded counter may include combined mechanical + electronic actuations or increment in coarse steps depending on firmware.
- **USB PTP NVRAM Only**: Legacy DIGIC 4–8 DSLRs (`.CR2`) and early RF/EF-M mirrorless bodies (`.CR3`) physically omit the lifetime shutter counter from image files. The counter lives solely in mainboard NVRAM and must be queried over USB via Canon's proprietary PTP command set (`gphoto2 --get-config /main/status/shuttercounter` on Linux/macOS, or desktop PTP utilities).

> Need to check a Canon `.CR3` locally in your browser (zero uploads, WebAssembly ExifTool)? Use the **[Canon .CR3 & USB Compatibility Matrix on ShutterVerify.com](https://shutterverify.com/canon-shutter-count)**.

### Canon EOS Compatibility Matrix

| Model | RAW Format | Rated Shutter Life | `.CR3` File Readout | Readout Method | Technical Notes |
| --- | --- | --- | --- | --- | --- |
| **EOS R1** | `.CR3` | 500,000 | No (unconfirmed) | USB PTP NVRAM | Electronic-first flagship; use USB PTP for verified NVRAM count |
| **EOS R3** | `.CR3` | 500,000 | Partial / Firmware-dependent | `.CR3` / USB PTP | Verify with USB PTP for mechanical-only breakdown |
| **EOS R5 Mark II** | `.CR3` | 500,000 | Yes | `.CR3` (`CMT3`) | Supported in `.CR3` via full ExifTool WASM parser |
| **EOS R5 / R5 C** | `.CR3` | 500,000 | Yes | `.CR3` (`CMT3`) | File counter can reflect combined mechanical + electronic releases |
| **EOS R6 Mark II** | `.CR3` | 400,000 | Yes | `.CR3` (`CMT3`) | Supported in `.CR3`; USB PTP gives separate mechanical count |
| **EOS R6** | `.CR3` | 300,000 | No (NVRAM preferred) | USB PTP NVRAM | Early firmware omitted reliable file counter; use USB PTP |
| **EOS R8** | `.CR3` | 100,000 | Yes | `.CR3` (`CMT3`) | EFCS + electronic shutter (no full mechanical first curtain) |
| **EOS R7** | `.CR3` | 200,000 | No | USB PTP NVRAM | No verified lifetime counter in `.CR3` MakerNote |
| **EOS R10** | `.CR3` | 100,000 | No | USB PTP NVRAM | Counter stored in NVRAM only |
| **EOS R50** | `.CR3` | 100,000 | Partial | `.CR3` / USB PTP | EFCS + electronic shutter |
| **EOS R100** | `.CR3` | 100,000 | No | USB PTP NVRAM | Counter stored in NVRAM only |
| **EOS R** | `.CR3` | 200,000 | No | USB PTP NVRAM | Physically absent from `.CR3` and `.JPG` files |
| **EOS RP** | `.CR3` | 100,000 | No | USB PTP NVRAM | Physically absent from `.CR3` and `.JPG` files |
| **EOS 1D X Mark III** | `.CR3` | 500,000 | No | In-Camera Menu / USB PTP | Visible in `Camera Status` menu (rounded to nearest 1,000) or USB PTP |
| **EOS 5D Mark IV** | `.CR2` | 150,000 | No | USB PTP NVRAM | `.CR2` contains no shutter count |
| **EOS 5D Mark III** | `.CR2` | 150,000 | No | USB PTP NVRAM | `.CR2` contains no shutter count |
| **EOS 6D Mark II** | `.CR2` | 100,000 | No | USB PTP NVRAM | `.CR2` contains no shutter count |
| **EOS 6D** | `.CR2` | 100,000 | No | USB PTP NVRAM | `.CR2` contains no shutter count |
| **EOS 90D** | `.CR3` | 120,000 | No | USB PTP NVRAM | Counter stored in NVRAM only |
| **EOS 80D** | `.CR2` | 100,000 | No | USB PTP NVRAM | `.CR2` contains no shutter count |
| **EOS 7D Mark II** | `.CR2` | 200,000 | No | USB PTP NVRAM | `.CR2` contains no shutter count |
| **EOS M50 / M50 Mark II** | `.CR3` | 100,000 | No (unverified) | USB PTP NVRAM | Use USB PTP for authoritative NVRAM value |
| **EOS M6 Mark II** | `.CR3` | 100,000 | No | USB PTP NVRAM | Counter stored in NVRAM only |

### Reading Canon NVRAM via `gphoto2` (Linux / macOS)

```bash
# Connect the camera over USB (ensure EOS Utility / Image Capture is closed)
gphoto2 --auto-detect
gphoto2 --get-config /main/status/shuttercounter
```

---

## 2. OM System & Olympus Hidden Service Menu

OM System and Olympus bodies (`OM-1`, `OM-1 Mark II`, `OM-5`, `E-M1 Mark II/III`, `E-M5 Mark II/III`, `E-M10` series, `PEN-F`) do **not** write the shutter count into `.ORF` or `.JPG` files. Instead, the camera firmware exposes an internal diagnostic screen directly on the rear LCD.

### Button Sequence

1. Start with the camera **powered OFF**.
2. Press and **hold the `MENU` button**, then turn the power switch **ON**.
3. Release `MENU` once the rear LCD illuminates.
4. Press `MENU` once to open the main menu, then navigate to the **Wrench (Setup)** tab and highlight **LCD Brightness / Monitor Adjust** (icon showing a monitor/sun).
5. Press **`RIGHT`** on the D-pad to enter the brightness adjustment screen (do not change the value).
6. Press **`INFO`**, then press **`OK`**.
   - A diagnostic splash screen displays the camera model name and internal firmware string.
7. Enter the unlock sequence on the D-pad and shutter release:
   - **`UP` → `DOWN` → `LEFT` → `RIGHT` → `SHUTTER` (full press) → `UP`**
8. Press **`RIGHT`** to switch to **Page 2** (`PAGE 2`).

### Page 2 Field Reference

| Code | Meaning |
| --- | --- |
| **`R`** | Total shutter releases (includes mechanical shutter; on some older bodies includes electronic shutter) |
| **`MS`** | **Mechanical Shutter count** (shown on newer OM System / Olympus bodies such as `OM-1`, `OM-5`, `E-M1 Mark III`) |
| **`S`** | Releases fired with flash |
| **`C`** | Sensor cleaning cycles / mirror cycles |
| **`U`** | Supersonic Wave Filter (SSWF) dust-reduction activations |
| **`V`** | Live View activations |
| **`B`** | In-Body Image Stabilization (IBIS) shots |

> Turn the camera **OFF** to exit the service menu safely. Do not press buttons on Page 3 or Page 4 unless performing factory diagnostics.

---

## 3. Panasonic Lumix Hidden Service Menu (`SHTCNT`)

Panasonic Lumix mirrorless bodies (`S5`, `S5 II`, `S5 IIX`, `S1`, `S1R`, `S1H`, `G9`, `G9 II`, `GH5`, `GH5 II`, `GH6`, `GH7`, `GX9`, `G85`, `GX85`) store lifetime actuation telemetry in NVRAM rather than `.RW2`/`.JPG` EXIF tags.

### Button Sequence (Most S-Series & G-Series Bodies)

1. Insert a memory card and set the drive-mode dial to **Single Shot** (not burst/timer).
2. Power the camera **OFF**.
3. Press and **hold three buttons simultaneously**:
   - **`DISP`** + **`AF/AE LOCK`** + **`RIGHT`** (on the D-pad/wheel)
   - *(On some older G/GX bodies, the combination is `DISP` + `WB` + `AF/AE LOCK`.)*
4. While holding all three buttons, turn the camera **ON**, then release all buttons.
5. Press the **Playback (`▶`)** button.
6. Press and **hold `AF/AE LOCK` + `LEFT`**, then press **`MENU/SET`** once to open the error log screen.
7. Repeat step 6 (**hold `AF/AE LOCK` + `LEFT`**, press **`MENU/SET`**) a second time to advance to **`CAMERA INFO. 2`**.

### `CAMERA INFO. 2` Field Reference

| Code | Meaning |
| --- | --- |
| **`PWRCNT`** | Total number of times the camera has been powered on |
| **`SHTCNT`** | **Mechanical shutter actuation count** |
| **`STBCNT`** | Built-in / hot-shoe flash firing count |
| **`PSVCNT`** | Power-save / auto-sleep activations |

> Power the camera **OFF** to exit cleanly. If the camera enters a service reset prompt on power-off, ensure you select the normal power-off option rather than factory reset.
