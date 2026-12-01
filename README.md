# Maxicze's Music Importer & Playlist Manager (Foundry VTT v12 / v13)

Moduł dodaje **Menedżer muzyki** – okno z trzema zakładkami, otwierane przyciskiem w zakładce **Playlisty** (tylko MG):

| Zakładka | Co robi |
|---|---|
| **Playlisty i edycja** | lista playlist z wyszukiwarką, tworzenie/usuwanie playlist, zmiana nazwy, trybu (po kolei / losowo / naraz / soundboard), sortowania i fade; edycja utworów w miejscu: nazwa, głośność, zapętlenie, fade, kolejność (góra/dół), odtwarzanie dla wszystkich, **odsłuch tylko u siebie**, usuwanie pojedyncze i grupowe |
| **Import z komputera** | wybór całego folderu (z podfolderami), pojedynczych plików lub przeciągnięcie ich na okno; pliki są wysyłane na serwer Foundry i dodawane do playlisty – jedna playlista albo **osobna playlista dla każdego podfolderu**; dodatkowo: utworzenie playlisty z folderu, który już jest na serwerze |
| **YouTube / SoundCloud** | wklejasz link do utworu albo całej playlisty/albumu, wybierasz utwory, **format (mp3, ogg, opus, m4a, flac, wav lub oryginalny)** i jakość, a moduł pobiera, konwertuje, wysyła do Foundry i tworzy playlistę |

**Integracja z Maxicze's Radio Stations:** jeśli moduł radia jest włączony, w zakładkach importu (z komputera, z folderu na serwerze, z YouTube/SoundCloud) pojawia się opcja **Utwórz stację radiową**. Po jej zaznaczeniu import zawsze trafia do nowej playlisty, a kliknięcie *Importuj* najpierw otwiera formularz nowej stacji (nazwa, częstotliwość, kolejność, kolor, logo) – zamiast listy playlist widać w nim playlistę, która powstanie z importu. Po zakończeniu importu stacja jest tworzona automatycznie. Anulowanie formularza anuluje import.

Dodatkowo: skrót klawiszowy (do ustawienia w *Configure Controls*) i API `game.modules.get("playlist-music-importer").api.open()`.

## Instalacja modułu

W Foundry: **Add-on Modules → Install Module**, w polu *Manifest URL* wklej:

```
https://github.com/Maxicze/playlist-music-importer/releases/latest/download/module.json
```

i kliknij *Install*, potem włącz moduł w świecie (*Manage Modules*).

Ręcznie: pobierz `playlist-music-importer.zip` z [Releases](https://github.com/Maxicze/playlist-music-importer/releases/latest)
i rozpakuj do `Data/modules/playlist-music-importer/`.

## Pobieranie z YouTube / SoundCloud – helper

Przeglądarka (i Foundry) nie potrafi sama pobierać z YouTube/SoundCloud, dlatego moduł ma mały program pomocniczy
`helper/server.js`, który uruchamiasz **na komputerze MG**. Używa on [yt-dlp](https://github.com/yt-dlp/yt-dlp) i ffmpeg.

### Windows – jednorazowo jeden dwuklik, potem wszystko samo

1. W Foundry otwórz *Menedżer muzyki → YouTube / SoundCloud* i kliknij **„Pobierz skrypt instalacyjny”**. Otwórz pobrany
   `MusicImporter-helper.cmd` – sam znajdzie moduł na tym komputerze (a gdy Foundry stoi gdzie indziej, pobierze pliki
   helpera z serwera Foundry albo z GitHuba), otworzy folder w Eksploratorze i zapyta, czy uruchomić instalator.
   (Można też ręcznie uruchomić `helper/install-windows.bat` z folderu modułu.)
   Instalator opisze, co zrobi, i zapyta o zgodę (bez uprawnień administratora):
   - jako środowisko użyje zainstalowanego Node.js **albo samej aplikacji Foundry** (dopiero gdy nie ma żadnego, pobierze przenośny Node.js ~30 MB),
   - zarejestruje link `foundry-music-helper:` (HKCU), przez który moduł uruchamia helpera,
   - opcjonalnie doda helpera do autostartu Windows,
   - uruchomi helpera, który sam pobierze do `%LOCALAPPDATA%\MusicImporterHelper\bin`: yt-dlp (~18 MB), ffmpeg + ffprobe (~100 MB) i deno (~45 MB, wymagany przez yt-dlp dla YouTube).
2. Od teraz moduł uruchamia helpera sam: przy wejściu w zakładkę *YouTube / SoundCloud*, jeśli helper nie działa,
   moduł **najpierw pyta o zgodę** (raz; można to wyłączyć w ustawieniach), a potem uruchamia go w tle (bez okna).
   Przeglądarka może zapytać o otwarcie „Foundry Music Importer Helper” – zaznacz „zawsze zezwalaj”.
3. yt-dlp aktualizuje się sam co 3 dni (YouTube często zmienia zabezpieczenia).

W zakładce *YouTube / SoundCloud* jest przycisk 📂 **Otwórz folder helpera** (działa, gdy helper działa lub jest
zainstalowany) – otwiera `helper/` w Eksploratorze, żeby ręcznie uruchomić `start-helper.bat` albo ponownie `install-windows.bat`.
Log instalatora (przy problemach): `%TEMP%\music-importer-install.log`.

Na liście utworów z linku można **kliknąć w nazwę i ją zmienić** – pod tą nazwą utwór trafi do playlisty i na serwer.

Odinstalowanie: `helper/uninstall-windows.bat` (usuwa wpisy z rejestru i folder `%LOCALAPPDATA%\MusicImporterHelper`).
Okno z logiem do diagnostyki: `helper/start-helper.bat`; log helpera działającego w tle: `%LOCALAPPDATA%\MusicImporterHelper\helper.log`.

### Linux / macOS

Zainstaluj `node`, `yt-dlp`, `ffmpeg` i `deno` menedżerem pakietów i uruchom `helper/start-helper.sh`.

### Opcje helpera

Helper nasłuchuje tylko na `127.0.0.1:47800`. Opcje: `--port 47800`, `--token SEKRET` (wpisz ten sam token w ustawieniach modułu),
`--jobs 2`, `--yt-dlp ŚCIEŻKA`, `--ffmpeg ŚCIEŻKA`, `--home FOLDER`, `--no-auto-setup`.

Działa też, gdy Foundry stoi na zdalnym serwerze lub The Forge – helper działa u MG, pobrany plik trafia do przeglądarki MG,
a ta wysyła go do Foundry zwykłym uploadem (na Forge ustaw w opcjach modułu *Miejsce zapisu plików* = The Forge).

Jeśli YouTube zacznie odrzucać pobieranie, a automatyczna aktualizacja nie pomogła: usuń `%LOCALAPPDATA%\MusicImporterHelper\bin\yt-dlp.exe` i uruchom helpera ponownie.

### Formaty

| Format | Uwagi |
|---|---|
| Oryginalny | bez konwersji (webm/opus lub m4a), najszybciej, nie wymaga ffmpeg do konwersji |
| MP3 | najbardziej uniwersalny |
| OGG Vorbis | mały rozmiar, świetnie działa w Foundry |
| Opus | najlepsza jakość/rozmiar (Safari może mieć problem) |
| M4A (AAC) | dobra zgodność, także Safari |
| FLAC / WAV | bezstratne kontenery – duże pliki, źródło i tak jest stratne |

> Pobieraj tylko materiały, do których masz prawa (własne nagrania, muzyka na wolnej licencji itp.) – regulamin YouTube zabrania pobierania treści bez zgody.

## Ustawienia modułu

Miejsce zapisu (Data / The Forge), domyślny folder (`music`), adres i token helpera, domyślny format i jakość,
domyślna głośność, liczba równoległych pobrań.

## Uwagi

- Usuwanie utworów/playlist nie kasuje plików z serwera.
- Nazwy plików są „oczyszczane” (bez polskich znaków i spacji), a nazwy utworów w playliście zostają oryginalne.
- Wymaga Foundry v12 lub v13 (ApplicationV2).
