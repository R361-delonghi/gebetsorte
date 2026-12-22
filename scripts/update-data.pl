#!/usr/bin/perl
# Aktualisiert die Gebetsorte-Daten aus drei Quellen und führt sie zusammen:
#   1. OpenStreetMap (Overpass API)  – Vorrang
#   2. Wikidata (SPARQL)
#   3. ergaenzungen.json              – eigene Liste aus Originalquellen
#
#   perl scripts/update-data.pl              # alle aktivierten Städte, Daten neu laden
#   perl scripts/update-data.pl berlin       # nur eine Stadt
#   perl scripts/update-data.pl --offline    # nichts laden, nur neu zusammenführen
#                                            # (z. B. nach Änderungen an ergaenzungen.json)
#   perl scripts/update-data.pl --abfrage    # nur die Overpass-Abfrage anzeigen
#   perl scripts/update-data.pl --neu        # Rohdaten neu laden, auch wenn sie jünger als 1 Stunde sind
#
# Ergebnis: data/<stadt>.json (für die App), data/bericht-<stadt>.json und
# data/bericht-<stadt>.txt (was gefunden, zusammengeführt und aussortiert wurde).
# Rohdaten der Quellen liegen in data/quellen/.
# Daten: © OpenStreetMap-Mitwirkende (ODbL 1.0), Wikidata (CC0).
use strict;
use warnings;
use utf8;
use FindBin;
use lib "$FindBin::Bin/lib";
use POSIX qw(strftime);
use JSON::PP;
use Gebetsorte qw(root read_json write_json settings http_get http_post_form
    haversine norm_name name_similar point_in prepare_polygon today);

binmode STDOUT, ':encoding(UTF-8)';
binmode STDERR, ':encoding(UTF-8)';
$| = 1;

my $ROOT = root();
my $S = settings();
my $JSON = JSON::PP->new->utf8->canonical;
my @religions = grep { $_->{enabled} } @{ $S->{religions} };
die "Keine Religion aktiviert (config/settings.json).\n" unless @religions;

my $offline = grep { $_ eq '--offline' } @ARGV;
my $show_query = grep { $_ eq '--abfrage' } @ARGV;   # nur die Overpass-Abfrage ausgeben
my $force = grep { $_ eq '--neu' } @ARGV;           # Rohdaten auf jeden Fall neu laden
my @wanted = grep { !/^--/ } @ARGV;
my @cities = grep {
    my $c = $_;
    @wanted ? scalar(grep { $_ eq $c->{id} } @wanted) : $c->{enabled}
} @{ $S->{cities} };
die "Keine passende Stadt gefunden.\n" unless @cities;

my $MERGE_D = $S->{merge}{maxDistanceMeters} // 50;
my $NAME_D  = $S->{merge}{sameNameMaxDistanceMeters} // 1500;
my $supp_file = "$ROOT/" . ($S->{supplements}{file} // 'ergaenzungen.json');
my $SUPP = -f $supp_file ? read_json($supp_file) : { orte => [] };
mkdir "$ROOT/data/$_" for grep { !-d "$ROOT/data/$_" } qw(quellen cache);

my @index;
for my $city (@cities) {
    print "== $city->{id} ==\n";
    my $prev = -f "$ROOT/data/$city->{id}.json" ? read_json("$ROOT/data/$city->{id}.json") : undef;

    # --- Rohdaten laden (oder aus data/quellen wiederverwenden) -------------
    my $raw_osm   = cached("$ROOT/data/quellen/$city->{id}-osm.json",      sub { load_osm($city) });
    my $raw_wd    = cached("$ROOT/data/quellen/$city->{id}-wikidata.json", sub { load_wikidata($city) });
    my $districts = load_districts($city);
    my $in_city = sub { my ($la, $lo) = @_; !@$districts || grep { $_->{kind} eq 'bezirk' && point_in($_, $la, $lo) } @$districts };

    my %report = (stadt => $city->{id}, erstellt => strftime('%Y-%m-%dT%H:%M:%S', localtime),
                  vorher => $prev ? scalar @{ $prev->{places} } : 0);

    # --- 1. OSM einordnen ----------------------------------------------------
    my ($osm, $osm_excl) = classify_osm($raw_osm->{elements} || []);
    my @places;
    for my $o (sort { $a->{prio} <=> $b->{prio} || $a->{id} cmp $b->{id} } @$osm) {
        my $hit = find_match(\@places, $o);
        if ($hit) { absorb($hit, $o, 'OSM-Duplikat'); next; }
        push @places, $o;
    }
    $report{osm} = { geladen => scalar @{ $raw_osm->{elements} || [] }, uebernommen => scalar(@places),
                     aussortiert => [ map { { id => $_->{id}, name => $_->{name}, grund => $_->{grund} } } @$osm_excl ], stand => $raw_osm->{osm3s}{timestamp_osm_base} };

    # --- Ausschlüsse und feste Zuordnungen aus ergaenzungen.json -------------
    my %excluded = map { $_->{id} => $_ } @{ $SUPP->{ausgeschlossen} || [] };
    my %mapped   = map { $_->{von} => $_->{zu} } @{ $SUPP->{zuordnungen} || [] };

    # --- 2. Wikidata ---------------------------------------------------------
    my (@wd_new, @wd_merged, @wd_skipped);
    for my $w (@{ wikidata_places($raw_wd) }) {
        if ($excluded{ $w->{id} }) { push @wd_skipped, { %$w, grund => 'ausgeschlossen: ' . $excluded{ $w->{id} }{grund} }; next; }
        if ($w->{dissolved}) { push @wd_skipped, { %$w, grund => "laut Wikidata aufgelöst/abgerissen ($w->{dissolved})" }; next; }
        my $hit = $mapped{ $w->{id} } ? (grep { $_->{id} eq $mapped{ $w->{id} } } @places)[0] : undef;
        $hit //= (grep { ($_->{tags}{wikidata} // '') eq $w->{qid} || ($w->{osm} && $_->{id} eq $w->{osm}) } @places)[0];
        if (!$hit && !defined $w->{lat}) { push @wd_skipped, { %$w, grund => 'keine Koordinaten und kein passender Ort gefunden' }; next; }
        if (!$hit && !$in_city->($w->{lat}, $w->{lon})) { push @wd_skipped, { %$w, grund => 'liegt außerhalb der Stadtgrenze' }; next; }
        $hit //= find_match(\@places, $w);
        if ($hit) { absorb($hit, $w, 'Wikidata'); push @wd_merged, { id => $w->{id}, name => $w->{name}, mit => $hit->{id}, mitName => $hit->{name} }; next; }
        push @places, $w;
        push @wd_new, $w;
    }
    $report{wikidata} = { geladen => scalar @{ $raw_wd->{items} || [] }, teilweise => ($raw_wd->{teilweise} ? 1 : 0),
                          zusammengefuehrt => \@wd_merged, uebersprungen => [ map { { id => $_->{id}, name => $_->{name}, grund => $_->{grund} } } @wd_skipped ] };

    # --- 3. Ergänzungen ------------------------------------------------------
    my (@erg_new, @erg_dupe, @erg_skip, @erg_enrich, @erg_osm_other);
    for my $e (grep { ($_->{stadt} // '') eq $city->{id} } @{ $SUPP->{orte} || [] }) {
        my $rel = (grep { $_->{id} eq ($e->{religion} // '') } @religions)[0];
        next unless $rel;
        my $p = supplement_place($e);
        if (!defined $p->{lat}) { push @erg_skip, { id => $p->{id}, name => $p->{name}, grund => 'keine Koordinaten (perl scripts/geocode.pl)' }; next; }
        if ($excluded{ $p->{id} }) { push @erg_skip, { id => $p->{id}, name => $p->{name}, grund => 'ausgeschlossen' }; next; }
        my $hit = $mapped{ $p->{id} } ? (grep { $_->{id} eq $mapped{ $p->{id} } } @places)[0] : find_match(\@places, $p);
        if ($hit && !$hit->{_supplement}) {
            absorb($hit, $p, 'Ergänzung');
            push @{ $e->{nurAnreichern} ? \@erg_enrich : \@erg_dupe }, { id => $p->{id}, name => $p->{name}, mit => $hit->{id}, mitName => $hit->{name} };
            next;
        }
        # In OSM aussortiert, aber derselbe Ort? (unter 50 m oder ähnlicher Name, gleiche Religion)
        my ($rel_osm) = grep {
            ($_->{religion} // '') eq $p->{religion} && defined $_->{lat} && length($_->{name} // '')
            && (haversine($p->{lat}, $p->{lon}, $_->{lat}, $_->{lon}) < $MERGE_D
                || (name_similar($p->{name}, $_->{name}) && haversine($p->{lat}, $p->{lon}, $_->{lat}, $_->{lon}) < 300))
        } @$osm_excl;
        if ($rel_osm && $rel_osm->{inaktiv}) {
            push @erg_skip, { id => $p->{id}, name => $p->{name}, grund => "in OSM als nicht mehr aktiv markiert: $rel_osm->{name} ($rel_osm->{id}); OSM hat Vorrang" };
            next;
        }
        if ($rel_osm) {
            $p->{osmId} = $rel_osm->{id};
            push @{ $p->{sources} }, { type => 'osm', id => $rel_osm->{id}, url => "https://www.openstreetmap.org/$rel_osm->{id}", note => "in OSM nicht als Gebetsort eingetragen ($rel_osm->{main})" };
            push @erg_osm_other, { id => $p->{id}, name => $p->{name}, osm => $rel_osm->{id}, osmName => $rel_osm->{name}, osmTag => $rel_osm->{main} };
        }
        push @places, $p;
        push @erg_new, $p;
    }
    $report{ergaenzungen} = { schonVorhanden => \@erg_dupe, uebersprungen => \@erg_skip, angereichert => \@erg_enrich, inOsmAndersEingetragen => \@erg_osm_other };

    # --- Ausschlüsse auch auf OSM anwenden -------------------------------------
    @places = grep { !$excluded{ $_->{id} } } @places;

    # --- Bezirke, Aufräumen, Status ------------------------------------------
    for my $p (@places) {
        my %d;
        for my $poly (@$districts) {
            next if $d{ $poly->{kind} };
            $d{ $poly->{kind} } = $poly->{name} if point_in($poly, $p->{lat}, $p->{lon});
        }
        $p->{district} = \%d;
        $p->{status} = (grep { ($_->{type} ne 'ergaenzung' && !$_->{note}) || ($_->{status} // '') eq 'bestätigt' } @{ $p->{sources} }) ? 'confirmed' : 'unconfirmed';
        delete @$p{ grep { /^_|^prio$|^dissolved$|^qid$|^osm$/ } keys %$p };
    }
    @places = sort { lc($a->{name}) cmp lc($b->{name}) } @places;

    # --- Bericht --------------------------------------------------------------
    my %by_src; my %by_bez;
    for my $p (@places) {
        my $main = $p->{sources}[0]{type};
        $by_src{$main}++;
        $by_bez{ $p->{district}{bezirk} // '(ohne Bezirk)' }{$main}++;
    }
    my %prev_ids = map { $_->{id} => 1 } @{ $prev->{places} || [] };
    $report{jetzt} = scalar @places;
    $report{wikidata}{neu} = [ map { brief($_) } @wd_new ];
    $report{ergaenzungen}{neu} = [ map { brief($_) } @erg_new ];
    $report{nachHauptquelle} = \%by_src;
    $report{nachBezirk} = \%by_bez;
    $report{neuGegenueberVorher} = [ map { brief($_) } grep { !$prev_ids{ $_->{id} } } @places ];
    $report{entfallenGegenueberVorher} = [ map { { id => $_->{id}, name => $_->{name} } } grep { my $id = $_->{id}; !grep { $_->{id} eq $id } @places } @{ $prev->{places} || [] } ];

    my $out = {
        city         => $city->{id},
        generated    => strftime('%Y-%m-%dT%H:%M:%SZ', gmtime),
        osmTimestamp => $raw_osm->{osm3s}{timestamp_osm_base},
        religions    => [ map { $_->{id} } @religions ],
        attribution  => '© OpenStreetMap-Mitwirkende',
        license      => 'ODbL 1.0',
        licenseUrl   => 'https://opendatacommons.org/licenses/odbl/1-0/',
        sourceUrl    => 'https://www.openstreetmap.org/copyright',
        sources      => {
            osm        => { name => 'OpenStreetMap', license => 'ODbL 1.0', url => 'https://www.openstreetmap.org/copyright' },
            wikidata   => { name => 'Wikidata', license => 'CC0 1.0', url => 'https://www.wikidata.org/' },
            ergaenzung => { name => 'Eigene Ergänzungsliste aus Originalquellen', url => '' },
        },
        count  => scalar @places,
        places => \@places,
    };
    write_json("$ROOT/data/$city->{id}.json", $out);
    write_json("$ROOT/data/bericht-$city->{id}.json", \%report);
    my $txt = report_text(\%report);
    open my $fh, '>:encoding(UTF-8)', "$ROOT/data/bericht-$city->{id}.txt" or die $!;
    print $fh $txt;
    close $fh;
    print $txt;
    push @index, { id => $city->{id}, count => scalar @places, generated => $out->{generated} };
}

my %have = map { $_->{id} => $_ } @index;
for my $c (@{ $S->{cities} }) {
    next if $have{ $c->{id} } || !-f "$ROOT/data/$c->{id}.json";
    my $d = read_json("$ROOT/data/$c->{id}.json");
    $have{ $c->{id} } = { id => $c->{id}, count => $d->{count}, generated => $d->{generated} };
}
write_json("$ROOT/data/index.json", { cities => [ map { $have{$_} } sort keys %have ] });
print "Fertig.\n";

# =============================================================================

sub cached {
    my ($file, $load) = @_;
    if ($offline) {
        die "Keine gespeicherten Rohdaten: $file (erst ohne --offline laufen lassen)\n" unless -f $file;
        return read_json($file);
    }
    # Frisch geladene Rohdaten (unter 1 Stunde alt) wiederverwenden: schont die Server,
    # z. B. wenn ein Lauf nach einem Fehler wiederholt wird. --neu erzwingt das Laden.
    if (-f $file && -M $file < 1 / 24 && !$force) {
        print "  verwende $file (jünger als 1 Stunde)\n";
        return read_json($file);
    }
    my $d = $load->();
    write_json($file, $d);
    return $d;
}

sub area_filter {
    my $a = shift;
    return 'area' . join '', map { sprintf '["%s"="%s"]', $_, $a->{$_} } sort keys %$a;
}

# Suchwörter als Regex. Mit $casefold werden Buchstaben als [Aa]-Klassen geschrieben:
# Overpass ist mit ",i" auf großen Gebieten sehr langsam.
sub words_regex {
    my $casefold = shift;
    my @parts;
    for my $r (@religions) {
        my %whole = map { lc($_) => 1 } @{ $r->{search}{wholeWordOnly} || [] };
        for my $w (@{ $r->{search}{nameWords} || [] }) {
            my $q = join '', map {
                /[a-zäöü]/i && $casefold ? '[' . uc($_) . lc($_) . ']' : /[.^\$*+?()\[\]{}|\\]/ ? "\\$_" : $_
            } split //, lc $w;
            my $nl = $casefold ? 'A-Za-z' : 'a-z';
            push @parts, $whole{ lc $w } ? "(^|[^$nl])${q}([^$nl]|\$)" : $q;
        }
    }
    return join '|', @parts;
}

sub load_osm {
    my $city = shift;
    my $area = area_filter($city->{osmArea});
    my $relig = join '|', map { quotemeta $_->{osm}{religion} } @religions;
    my %bv = map { $_ => 1 } map { @{ $_->{search}{buildingValues} || [] } } @religions;
    my $bvals = join '|', sort keys %bv;
    my $words = words_regex(1);
    my $q = <<"Q";
[out:json][timeout:300];
$area->.a;
nwr["name"](area.a)->.k_name;
nwr["alt_name"](area.a)->.k_alt_name;
nwr["official_name"](area.a)->.k_official_name;
nwr["old_name"](area.a)->.k_old_name;
(
  nwr["amenity"="place_of_worship"]["religion"~"^($relig)\$"](area.a);
  nwr["religion"~"^($relig)\$"](area.a);
  nwr["amenity"="place_of_worship"][!"religion"](area.a);
Q
    $q .= qq{  nwr["building"~"^($bvals)\$"](area.a);\n} if $bvals;
    if ($words) { $q .= "  nwr.k_$_" . qq{["$_"~"$words"];\n} for qw(name alt_name official_name old_name) }
    $q .= ");\nout center tags;\n";
    if ($show_query) { print $q; exit 0 }
    my $d = overpass($q);
    printf "  OSM: %d Elemente geladen\n", scalar @{ $d->{elements} };
    return $d;
}

sub load_districts {
    my $city = shift;
    my %lv = %{ $city->{districtLevels} || {} };
    return [] unless %lv;
    my $file = "$ROOT/data/cache/$city->{id}-grenzen.json";
    my $d;
    if (-f $file && ($offline || -M $file < 30)) {
        $d = read_json($file);
    } else {
        die "Keine gespeicherten Grenzen: $file\n" if $offline;
        my $area = area_filter($city->{osmArea});
        my $levels = join '|', map { quotemeta } values %lv;
        $d = overpass(qq{[out:json][timeout:180];\n$area->.a;\nrel["boundary"="administrative"]["admin_level"~"^($levels)\$"](area.a);\nout geom;\n});
        write_json($file, $d);
    }
    my %name_of_level = reverse %lv;
    my @polys;
    for my $r (@{ $d->{elements} }) {
        my $kind = $name_of_level{ $r->{tags}{admin_level} } or next;
        push @polys, prepare_polygon($r, $kind);
    }
    printf "  %d Bezirks-/Ortsteilgrenzen\n", scalar @polys;
    return \@polys;
}

sub overpass {
    my $query = shift;
    my $last_err;
    my @urls = @{ $S->{overpass}{endpoints} };
    my $wait = 10;
    for my $round (1 .. 4) {
        for my $url (@urls) {
            my ($code, $content) = http_post_form($url, $S->{overpass}{userAgent} || 'gebetsorte-app/1.0', data => $query);
            if ($code eq '200') {
                my $d = eval { $JSON->decode($content) };
                return $d if $d && $d->{elements};
                $last_err = "$url: ungültige Antwort";
            } else {
                $last_err = "$url: HTTP $code";
            }
            print STDERR "  Warnung: $last_err\n";
        }
        last if $round == 4;
        print STDERR "  Server ausgelastet, warte ${wait}s …\n";
        sleep $wait;
        $wait *= 2;
    }
    die "Overpass-Abfrage fehlgeschlagen: $last_err\n";
}

# OSM-Elemente prüfen: übernehmen (mit Priorität) oder mit Grund aussortieren.
sub classify_osm {
    my $elements = shift;
    my $words = words_regex();
    my %rel_of = map { $_->{osm}{religion} => $_ } @religions;
    my (@ok, @excl);
    for my $e (@$elements) {
        my $t = $e->{tags} || {};
        my ($lat, $lon) = $e->{type} eq 'node' ? ($e->{lat}, $e->{lon}) : ($e->{center}{lat}, $e->{center}{lon});
        next unless defined $lat;
        my $name = $t->{name} // '';
        my $names = join ' ', grep { defined } @$t{qw(name alt_name official_name old_name short_name operator)};
        my $name_hit = $words && $names =~ /$words/i;
        my $rel = $t->{religion} ? $rel_of{ $t->{religion} } : undef;
        my $main = main_tag($t);
        my ($prio, $why);

        if (grep { /^(disused|was|abandoned|demolished|removed|razed):/ } keys %$t or ($t->{disused} // '') eq 'yes') {
            $why = 'in OSM als nicht mehr aktiv markiert (' . join(', ', map { "$_=$t->{$_}" } grep { /^(disused|was|abandoned|demolished|removed|razed)(:|$)/ } sort keys %$t) . ')';
        } elsif (($t->{amenity} // '') eq 'place_of_worship' && $rel) {
            $prio = 1;
        } elsif (($t->{amenity} // '') eq 'place_of_worship' && !$t->{religion}) {
            if ($name_hit) { $prio = 2; $rel = guess_religion($names) }
            else { $why = 'Gebetsort ohne Religionsangabe, Name ohne Hinweis' . ($name ? " („$name“)" : ' (ohne Namen)') }
        } elsif (($t->{amenity} // '') eq 'place_of_worship') {
            $why = "Gebetsort einer anderen Religion (religion=$t->{religion})";
        } elsif ($t->{building} && !$main && (my $br = building_religion($t))) {
            $prio = 3; $rel = $br;
        } elsif (($t->{type} // '') eq 'site' && $name_hit) {
            $prio = 4; $rel = guess_religion($names);
        } elsif ($rel && !$main && $name_hit) {
            $prio = 2;    # religion=… ohne amenity, Name passt (z. B. nur als Name eingetragen)
        } else {
            $why = $main ? "kein Gebetsort ($main)" : $rel ? 'religion=' . $t->{religion} . ' ohne Gebetsort-Merkmal' : 'Name passt, aber kein Gebetsort';
        }
        my $id = "$e->{type}/$e->{id}";
        if (!$prio) {
            push @excl, { id => $id, name => $name, grund => $why, lat => $lat, lon => $lon,
                          religion => ($rel ? $rel->{id} : undef), address => { street => $t->{'addr:street'}, housenumber => $t->{'addr:housenumber'} },
                          inaktiv => ($why =~ /nicht mehr aktiv/ ? 1 : 0), main => $main };
            next;
        }
        $rel //= $religions[0];
        push @ok, {
            id => $id, osmId => $id, religion => $rel->{id}, name => $name, prio => $prio,
            lat => 0 + sprintf('%.6f', $lat), lon => 0 + sprintf('%.6f', $lon),
            address => {
                street => $t->{'addr:street'}, housenumber => $t->{'addr:housenumber'},
                postcode => $t->{'addr:postcode'}, city => $t->{'addr:city'}, suburb => $t->{'addr:suburb'},
            },
            tags => $t,
            sources => [ { type => 'osm', id => $id, url => "https://www.openstreetmap.org/$id" } ],
        };
    }
    printf "  OSM: %d übernommen, %d aussortiert\n", scalar @ok, scalar @excl;
    return (\@ok, [ sort { $a->{grund} cmp $b->{grund} || $a->{name} cmp $b->{name} } @excl ]);   # Felder lat/lon/… werden beim Bericht entfernt
}

sub main_tag {
    my $t = shift;
    for my $k (qw(shop office craft diplomatic healthcare tourism leisure club landuse historic highway public_transport emergency)) {
        return "$k=$t->{$k}" if $t->{$k};
    }
    return "amenity=$t->{amenity}" if $t->{amenity} && $t->{amenity} ne 'place_of_worship';
    return "cemetery" if ($t->{landuse} // '') eq 'cemetery';
    return '';
}

sub building_religion {
    my $t = shift;
    my @r = grep { my $r = $_; grep { $_ eq $t->{building} } @{ $r->{search}{buildingValues} || [] } } @religions;
    return undef unless @r;
    if ($t->{religion}) { my ($m) = grep { $_->{osm}{religion} eq $t->{religion} } @r; return $m }
    return @r == 1 ? $r[0] : undef;    # z. B. building=temple ist mehrdeutig
}

sub guess_religion {
    my $names = shift;
    for my $r (@religions) {
        for my $w (@{ $r->{search}{nameWords} || [] }) { return $r if $names =~ /\Q$w\E/i }
    }
    return $religions[0];
}

# --- Wikidata ----------------------------------------------------------------
sub load_wikidata {
    my $city = shift;
    my $partial = 0;
    my $wd = $city->{wikidata} or return { items => [] };
    my $ua = $S->{wikidata}{userAgent};
    my $ep = $S->{wikidata}{endpoint};
    my @items;
    for my $r (@religions) {
        for my $cls (@{ $r->{search}{wikidataClasses} || [] }) {
            # Unterklassen einzeln holen (P279* im großen Abfrage läuft sonst in Zeitüberschreitungen)
            my $sub = sparql($ep, $ua, "SELECT ?t WHERE { ?t wdt:P279* wd:$cls . }");
            my $values = join ' ', map { my $v = $_->{t}{value}; $v =~ s{.*/}{wd:}; $v } @{ $sub->{results}{bindings} };
            my $fields = 'OPTIONAL { ?item wdt:P625 ?coord . } OPTIONAL { ?item wdt:P11693 ?osmNode . } OPTIONAL { ?item wdt:P10689 ?osmWay . } '
                . 'OPTIONAL { ?item wdt:P402 ?osmRel . } OPTIONAL { ?item wdt:P6375 ?street . } OPTIONAL { ?item wdt:P856 ?website . } '
                . 'OPTIONAL { ?item wdt:P576 ?dissolved . } OPTIONAL { ?item wdt:P5816 ?state . } '
                . 'SERVICE wikibase:label { bd:serviceParam wikibase:language "de,en,tr,ar,id,bs,sq,ur,fa,mul". }';
            my $sel = 'SELECT ?item ?itemLabel ?coord ?osmNode ?osmWay ?osmRel ?street ?website ?dissolved ?state WHERE';
            my ($w, $s, $e, $n) = @{ $wd->{bbox} };
            my $q1 = "$sel { { SELECT DISTINCT ?item WHERE { VALUES ?mt { $values } ?item wdt:P31 ?mt . ?item wdt:P131 ?ort . ?ort wdt:P131* wd:$wd->{item} . } } $fields }";
            my $q2 = "$sel { SERVICE wikibase:box { ?item wdt:P625 ?c . bd:serviceParam wikibase:cornerWest \"Point($w $s)\"^^geo:wktLiteral . "
                . "bd:serviceParam wikibase:cornerEast \"Point($e $n)\"^^geo:wktLiteral . } VALUES ?mt { $values } ?item wdt:P31 ?mt . $fields }";
            # q2 (Umkreis, schnell) ist Pflicht; q1 (Verwaltungszugehörigkeit, findet auch Einträge
            # ohne Koordinaten) ist eine Zusatzabfrage, die bei Überlastung entfallen darf.
            for ([$q2, 0], [$q1, 1]) {
                my ($q, $optional) = @$_;
                my $res = sparql($ep, $ua, $q, $optional) or do { $partial = 1; next };
                push @items, map { { %$_, religion => { type => 'literal', value => $r->{id} } } } @{ $res->{results}{bindings} };
            }
        }
    }
    printf "  Wikidata: %d Zeilen geladen%s\n", scalar @items, $partial ? ' (ohne Zusatzabfrage)' : '';
    return { items => \@items, ($partial ? (teilweise => JSON::PP::true) : ()) };
}

sub sparql {
    my ($ep, $ua, $q, $optional) = @_;
    print STDERR "  SPARQL: $q\n" if $ENV{GEBETSORTE_DEBUG};
    for my $try (1 .. 3) {
        my ($code, $body) = http_post_form($ep, $ua, query => $q, format => 'json');
        my $d = $code eq '200' ? eval { $JSON->decode($body) } : undef;
        return $d if $d;
        my ($msg) = ($body // '') =~ /((?:MalformedQuery|QueryTimeout|TimeoutException|Exception)[^\n]{0,160})/;
        print STDERR "  Wikidata: HTTP $code" . ($msg ? " ($msg)" : '') . ", neuer Versuch …\n";
        sleep 5 * $try;
    }
    if ($optional) {
        print STDERR "  Warnung: Wikidata-Zusatzabfrage (Verwaltungszugehörigkeit) fehlgeschlagen, es fehlen höchstens Einträge ohne Koordinaten.\n";
        return undef;
    }
    die "Wikidata-Abfrage fehlgeschlagen.\n";
}

sub wikidata_places {
    my $raw = shift;
    my %by;
    for my $b (@{ $raw->{items} || [] }) {
        (my $qid = $b->{item}{value}) =~ s{.*/}{};
        my $w = $by{$qid} //= { id => "wikidata/$qid", qid => $qid, religion => $b->{religion}{value}, tags => { wikidata => $qid } };
        my $label = $b->{itemLabel}{value} // '';
        $w->{name} = $label if $label && $label ne $qid;
        if (($b->{coord}{value} // '') =~ /Point\(([-\d.]+) ([-\d.]+)\)/) { $w->{lon} //= 0 + sprintf('%.6f', $1); $w->{lat} //= 0 + sprintf('%.6f', $2) }
        $w->{osm} //= "node/$b->{osmNode}{value}" if $b->{osmNode};
        $w->{osm} //= "way/$b->{osmWay}{value}" if $b->{osmWay};
        $w->{osm} //= "relation/$b->{osmRel}{value}" if $b->{osmRel};
        $w->{tags}{website} //= $b->{website}{value} if $b->{website};
        $w->{dissolved} //= substr($b->{dissolved}{value}, 0, 10) if $b->{dissolved};
        if ($b->{street}) {
            my $s = $b->{street}{value};
            my ($str, $hn, $plz) = $s =~ /^(.*?)\s+(\d+\S*)\s*,\s*(\d{5})/;
            $w->{address} //= $str ? { street => $str, housenumber => $hn, postcode => $plz, city => 'Berlin' } : { street => $s };
        }
    }
    for my $w (values %by) {
        $w->{name} //= '';
        $w->{address} //= {};
        $w->{sources} = [ { type => 'wikidata', id => $w->{qid}, url => "https://www.wikidata.org/wiki/$w->{qid}" } ];
    }
    return [ sort { $a->{qid} cmp $b->{qid} } values %by ];
}

# --- Ergänzungen ---------------------------------------------------------------
sub supplement_place {
    my $e = shift;
    my $a = $e->{adresse} || {};
    my @src = (($e->{quelle} || ()), @{ $e->{weitereQuellen} || [] });
    return {
        id => "erg/$e->{id}", religion => $e->{religion}, name => $e->{name},
        lat => $e->{lat}, lon => $e->{lon},
        address => { street => $a->{strasse}, housenumber => $a->{hausnummer}, postcode => $a->{plz}, city => $a->{ort}, suburb => $e->{ortsteil} },
        tags => { ($e->{verband} ? (operator_group => $e->{verband}) : ()), ($e->{webseite} ? (website => $e->{webseite}) : ()) },
        note => $e->{notiz},
        precision => $e->{koordinatenGenauigkeit},
        _supplement => 1,
        sources => [ map { { type => 'ergaenzung', url => $_->{url}, title => $_->{titel}, kind => $_->{art},
                             checked => $e->{geprueft}, status => $e->{status} } } @src ],
    };
}

# --- Zusammenführen -------------------------------------------------------------
# Gleicher Ort: Abstand unter 50 m oder sehr ähnlicher Name (bis 1,5 km).
# Ausnahme: Zwei klar verschiedene Namen mit zwei verschiedenen vollständigen Adressen
# bleiben getrennt, auch wenn sie nah beieinander liegen (z. B. Nachbarhäuser).
sub find_match {
    my ($list, $p) = @_;
    my ($best, $bd);
    for my $q (@$list) {
        next if $q->{religion} ne $p->{religion};
        my $d = haversine($p->{lat}, $p->{lon}, $q->{lat}, $q->{lon});
        my $sim = name_similar($p->{name}, $q->{name});
        my $ok = ($d < $MERGE_D && !distinct($p, $q, $sim)) || ($sim && $d < $NAME_D);
        ($best, $bd) = ($q, $d) if $ok && (!defined $bd || $d < $bd);
    }
    return $best;
}

sub distinct {
    my ($p, $q, $sim) = @_;
    return 0 if $sim || !length norm_name($p->{name}) || !length norm_name($q->{name});
    my ($pa, $qa) = ($p->{address} || {}, $q->{address} || {});
    return 0 unless $pa->{street} && $pa->{housenumber} && $qa->{street} && $qa->{housenumber};
    my $k = sub { my $a = shift; my $s = lc "$a->{street} $a->{housenumber}"; $s =~ s/str(asse|aße|\.)/str/g; $s =~ s/\s+//g; $s =~ s/[-–\/].*//; $s };
    return $k->($pa) ne $k->($qa);
}

# Zweitquelle an den Ort hängen; fehlende Angaben auffüllen (Vorrang hat, was schon da ist).
sub absorb {
    my ($into, $from, $kind) = @_;
    push @{ $into->{sources} }, @{ $from->{sources} || [] };
    $into->{name} = $from->{name} if !length($into->{name} // '') && length($from->{name} // '');
    my ($ia, $fa) = ($into->{address} ||= {}, $from->{address} || {});
    if (!$ia->{street} && $fa->{street}) { $ia->{$_} = $fa->{$_} for qw(street housenumber postcode city) }
    else { $ia->{$_} //= $fa->{$_} for qw(postcode city) }
    $ia->{suburb} //= $fa->{suburb};
    for my $k (keys %{ $from->{tags} || {} }) { $into->{tags}{$k} //= $from->{tags}{$k} }
    $into->{note} //= $from->{note} if $from->{note};
    push @{ $into->{_absorbed} }, $from->{id};
}

sub brief {
    my $p = shift;
    my $a = $p->{address} || {};
    return { id => $p->{id}, name => $p->{name}, bezirk => $p->{district}{bezirk}, ortsteil => $p->{district}{ortsteil},
             adresse => join(' ', grep { $_ } $a->{street}, $a->{housenumber}) . ($a->{postcode} ? ", $a->{postcode}" : ''),
             quelle => $p->{sources}[0]{url} };
}

sub report_text {
    my $r = shift;
    my @l;
    push @l, "Bericht $r->{stadt} ($r->{erstellt})", '';
    push @l, "Orte vorher: $r->{vorher}   jetzt: $r->{jetzt}";
    push @l, sprintf '  nach Hauptquelle: %s', join ', ', map { "$_ $r->{nachHauptquelle}{$_}" } sort keys %{ $r->{nachHauptquelle} };
    push @l, "OSM: $r->{osm}{geladen} Elemente geladen, $r->{osm}{uebernommen} Orte übernommen (Stand $r->{osm}{stand})";
    push @l, '', 'Nach Bezirk (OSM / Wikidata / Ergänzung):';
    for my $b (sort keys %{ $r->{nachBezirk} }) {
        my $x = $r->{nachBezirk}{$b};
        push @l, sprintf '  %-28s %3d  (%d / %d / %d)', $b, ($x->{osm} // 0) + ($x->{wikidata} // 0) + ($x->{ergaenzung} // 0),
            $x->{osm} // 0, $x->{wikidata} // 0, $x->{ergaenzung} // 0;
    }
    push @l, '', 'Neu gegenüber vorher:';
    push @l, map { "  + $_->{name} — $_->{adresse} ($_->{bezirk}) — $_->{quelle}" } @{ $r->{neuGegenueberVorher} };
    push @l, '', 'Entfallen gegenüber vorher:', map { "  - $_->{name} ($_->{id})" } @{ $r->{entfallenGegenueberVorher} } if @{ $r->{entfallenGegenueberVorher} };
    push @l, '', 'Wikidata zusammengeführt:', map { "  = $_->{name} → $_->{mitName} ($_->{mit})" } @{ $r->{wikidata}{zusammengefuehrt} };
    push @l, '', 'Wikidata übersprungen:', map { "  ! $_->{name} ($_->{id}): $_->{grund}" } @{ $r->{wikidata}{uebersprungen} } if @{ $r->{wikidata}{uebersprungen} };
    push @l, '', 'Ergänzungen, die inzwischen in OSM/Wikidata stehen (können aus ergaenzungen.json raus):',
        map { "  = $_->{name} → $_->{mitName} ($_->{mit})" } @{ $r->{ergaenzungen}{schonVorhanden} } if @{ $r->{ergaenzungen}{schonVorhanden} };
    push @l, '', 'Ergänzungen, die einen OSM/Wikidata-Eintrag nur um Adresse/Quelle ergänzen:',
        map { "  + $_->{name} → $_->{mitName} ($_->{mit})" } @{ $r->{ergaenzungen}{angereichert} } if @{ $r->{ergaenzungen}{angereichert} };
    push @l, '', 'Ergänzungen, die in OSM stehen, aber nicht als Gebetsort (dort korrigieren):',
        map { "  ~ $_->{name} → $_->{osmName} ($_->{osm}, $_->{osmTag})" } @{ $r->{ergaenzungen}{inOsmAndersEingetragen} } if @{ $r->{ergaenzungen}{inOsmAndersEingetragen} };
    push @l, '', 'Ergänzungen übersprungen:', map { "  ! $_->{name}: $_->{grund}" } @{ $r->{ergaenzungen}{uebersprungen} } if @{ $r->{ergaenzungen}{uebersprungen} };
    push @l, '', 'OSM aussortiert:', map { "  - $_->{name} ($_->{id}): $_->{grund}" } grep { length $_->{name} || $_->{grund} !~ /^kein Gebetsort/ } @{ $r->{osm}{aussortiert} };
    my $quiet = grep { !length $_->{name} && $_->{grund} =~ /^kein Gebetsort/ } @{ $r->{osm}{aussortiert} };
    push @l, "  (+ $quiet unbenannte Nicht-Gebetsorte)" if $quiet;
    return join("\n", @l) . "\n";
}
