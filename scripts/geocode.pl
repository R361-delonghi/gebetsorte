#!/usr/bin/perl
# Koordinaten für die Ergänzungsliste über Nominatim (OpenStreetMap) bestimmen.
#
#   perl scripts/geocode.pl                       # fehlende Koordinaten in ergaenzungen.json ergänzen
#   perl scripts/geocode.pl --alle                # alle Einträge neu bestimmen
#   perl scripts/geocode.pl "Riemannstraße 26, 10961 Berlin"   # eine Adresse nachschlagen
#
# Höchstens eine Anfrage pro Sekunde, eigener User-Agent (config/settings.json → nominatim).
# Ergebnisse werden in data/cache/nominatim.json zwischengespeichert.
use strict;
use warnings;
use utf8;
use FindBin;
use lib "$FindBin::Bin/lib";
use Gebetsorte qw(root read_json write_json settings nominatim_search);

binmode STDOUT, ':encoding(UTF-8)';
@ARGV = map { utf8::is_utf8($_) ? $_ : do { my $s = $_; utf8::decode($s); $s } } @ARGV;

if (@ARGV && $ARGV[0] !~ /^--/) {
    my ($street, $plz, $city) = $ARGV[0] =~ /^\s*(.+?)\s*,\s*(\d{5})?\s*(.*?)\s*$/;
    my $r = lookup($street // $ARGV[0], $plz, $city || 'Berlin');
    print $r ? sprintf("%.6f, %.6f  (%s, Genauigkeit: %s)\n%s\n", $r->{lat}, $r->{lon}, bezirk_of($r), $r->{precision}, $r->{display})
             : "Nicht gefunden.\n";
    exit;
}

my $all = grep { $_ eq '--alle' } @ARGV;
my $file = root() . '/' . settings()->{supplements}{file};
my $d = read_json($file);
my $n = 0;
for my $o (@{ $d->{orte} }) {
    next if !$all && defined $o->{lat} && defined $o->{lon};
    my $a = $o->{adresse} || {};
    my $street = join ' ', grep { defined && length } $a->{strasse}, $a->{hausnummer};
    my $r = lookup($street, $a->{plz}, $a->{ort} || 'Berlin');
    if (!$r) { print "  NICHT GEFUNDEN: $o->{name} ($street)\n"; next; }
    @$o{qw(lat lon)} = (0 + sprintf('%.6f', $r->{lat}), 0 + sprintf('%.6f', $r->{lon}));
    $o->{koordinatenGenauigkeit} = $r->{precision};
    $o->{bezirk} //= bezirk_of($r);
    $o->{ortsteil} //= $r->{address}{suburb};
    printf "  %-45s %.5f, %.5f  %s\n", $o->{name}, $o->{lat}, $o->{lon}, $r->{precision};
    $n++;
}
write_json($file, $d);
print "$n Einträge geokodiert.\n";

sub lookup {
    my ($street, $plz, $city) = @_;
    my @tries = (
        [ 'Hausnummer', street => $street, postalcode => $plz, city => $city, country => 'Deutschland' ],
        [ 'Hausnummer', street => $street, city => $city, country => 'Deutschland' ],
    );
    (my $only = $street) =~ s/\s+\d+\s*[a-zA-Z]?$//;
    push @tries, [ 'Straße', street => $only, postalcode => $plz, city => $city, country => 'Deutschland' ] if $only ne $street;
    for my $t (@tries) {
        my ($prec, %q) = @$t;
        delete $q{postalcode} unless $q{postalcode};
        my $r = nominatim_search(%q) or next;
        # Treffer ohne Hausnummer gilt nur als Straßengenau
        $prec = 'Straße' if $prec eq 'Hausnummer' && !$r->{address}{house_number};
        return { %$r, precision => $prec };
    }
    return undef;
}

sub bezirk_of { my $a = shift->{address} || {}; $a->{borough} // $a->{city_district} // '' }
