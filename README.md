# Moje Drogi

Aplikacja w przeglądarce (PWA), na telefonie i na komputerze. Mapa OpenStreetMap z Twoją pozycją, wyszukiwanie adresów w całej Polsce i nawigacja głosowa po polsku najkrótszą drogą samochodem.

## Co jest na ekranie
- **Mapa**: Twoja pozycja jako strzałka (kierunek jazdy, a na postoju kompas, jeśli przeglądarka go podaje). Przyciski: śledzenie pozycji, widok **3D / 2D**, tryb mapy (auto, ciemna, jasna), mapa na cały ekran.
- **Wyszukiwarka**: podczas pisania podpowiada adresy, ulice i miejscowości w Polsce (np. „Floriańska 15 Kraków”); bliższe wyniki są wyżej.
- **Nawigacja**: „Nawiguj do adresu” → wybierz adres → „Wyznacz trasę” → „Start”. Manewr na górze ekranu, komunikaty głosowe, czas przyjazdu i nowa trasa po zjechaniu z obecnej. Ekran nie gaśnie podczas nawigacji.

## Jak to działa
- Adresy wyszukuje Photon (geokoder OpenStreetMap). Serwer dostaje tylko wpisany tekst i przybliżoną pozycję (żeby bliższe wyniki były wyżej).
- Trasy wyznacza Valhalla (serwer tras OpenStreetMap prowadzony przez FOSSGIS): najkrótsza droga samochodem, nie najszybsza. Serwer dostaje tylko punkt startu i celu.
- Widok 3D to efekt CSS na mapie Leaflet: mapa jest pochylona i obrócona w kierunku jazdy, gdy śledzi Twoją pozycję.
- Aplikacja niczego nie zapisuje poza ustawieniami (tryb mapy, 3D/2D, wyciszenie) w pamięci przeglądarki.

## Uruchomienie
Lokalizacja w przeglądarce działa tylko na stronach **https://**. Aplikacja jest na GitHub Pages: każde wysłanie na gałąź `main` publikuje nową wersję. Przy każdej zmianie podnieś numer `CACHE` w `sw.js`.

Na telefonie otwórz adres i wybierz „Dodaj do ekranu głównego”.

Test na komputerze: `python3 -m http.server 8000` w tym folderze, potem http://localhost:8000.

## Ograniczenia
- Wyszukiwanie i wyznaczanie trasy wymagają internetu.
- Przeglądarka przestaje podawać pozycję, gdy ekran zgaśnie albo przełączysz aplikację, więc podczas nawigacji trzymaj telefon w uchwycie z otwartą aplikacją.
- Safari na iPhonie nie podaje kompasu bez osobnej zgody, więc na postoju strzałka pokazuje ostatni kierunek jazdy albo północ.
