package Gebetsorte;
# Gemeinsame Hilfsfunktionen für die Daten-Skripte (nur Perl-Kernmodule + curl).
use strict;
use warnings;
use utf8;
use JSON::PP;
use File::Temp qw(tempfile);
use File::Basename qw(dirname);
use File::Spec;
use Time::HiRes qw(time sleep);
use Exporter 'import';
use Unicode::Normalize ();

our @EXPORT_OK = qw(
    root read_json write_json settings http_get http_post_form
    haversine norm_name name_similar point_in prepare_polygon
    nominatim_search today
);

my $JSON = JSON::PP->new->utf8->canonical;

sub root { File::Spec->rel2abs(File::Spec->catdir(dirname(__FILE__), '..', '..')) }

sub read_json {
    my $file = shift;
    open my $fh, '<:raw', $file or die "Kann $file nicht lesen: $!\n";
    local $/;
    my $d = eval { $JSON->decode(<$fh>) };
    die "Fehler in $file: $@" if $@;
    return $d;
}

sub write_json {
    my ($file, $data) = @_;
    my $tmp = "$file.tmp";
    open my $fh, '>:raw', $tmp or die "Kann $tmp nicht schreiben: $!\n";
    print $fh JSON::PP->new->utf8->canonical->pretty->indent_length(2)->encode($data);
    close $fh;
    rename $tmp, $file or die "Kann $file nicht schreiben: $!\n";
}

my $SETTINGS;
sub settings { $SETTINGS //= read_json(root() . '/config/settings.json') }

sub today { my @t = localtime; sprintf '%04d-%02d-%02d', $t[5] + 1900, $t[4] + 1, $t[3] }

# curl nutzt die Zertifikate des Systems (Perl allein kann sie nicht prüfen).
# Gibt (Statuscode, Inhalt als Bytes) zurück.
sub _curl {
    my @args = @_;
    open my $fh, '-|', 'curl', '-sS', '--compressed', '--max-time', '330', @args, '-w', "\n%{http_code}"
        or die "curl nicht gefunden: $!\n";
    binmode $fh, ':raw';
    local $/;
    my $body = <$fh> // '';
    close $fh;
    my ($content, $code) = $body =~ /\A(.*)\n(\d{3})\z/s;
    return ($code // '000', $content // '');
}

sub http_get {
    my ($url, $ua, @headers) = @_;
    return _curl('-G', '-A', $ua, (map { ('-H', $_) } @headers), $url);
}

# Formular-POST; Werte werden aus Temp-Dateien gelesen (keine Shell, kein Quoting-Problem).
sub http_post_form {
    my ($url, $ua, %fields) = @_;
    my (@args, @tmp);
    for my $k (sort keys %fields) {
        my ($fh, $f) = tempfile();
        binmode $fh, ':encoding(UTF-8)';
        print $fh $fields{$k};
        close $fh;
        push @tmp, $f;
        push @args, '--data-urlencode', "$k\@$f";
    }
    my @r = _curl('-A', $ua, @args, $url);
    unlink @tmp;
    return @r;
}

sub haversine {
    my ($la1, $lo1, $la2, $lo2) = @_;
    my $r = 6371008.8;
    my $p = atan2(1, 1) / 45;
    my $dla = ($la2 - $la1) * $p;
    my $dlo = ($lo2 - $lo1) * $p;
    my $a = sin($dla / 2)**2 + cos($la1 * $p) * cos($la2 * $p) * sin($dlo / 2)**2;
    return 2 * $r * atan2(sqrt($a), sqrt(1 - $a));
}

# Name vereinheitlichen: klein, ohne Akzente, ohne Gattungswörter und Rechtsformen.
my @STOP = qw(moschee mosque mosquee camii cami camisi mescid mescidi masjid masdschid xhamia mizgefta
    e v ev berlin der die das und zu in von islamische islamisches islamischer islamic
    kulturverein kulturzentrum verein gemeinde zentrum center al el ditib igmg vikz);
my %STOP = map { $_ => 1 } @STOP;
sub norm_name {
    my $s = lc(shift // '');
    $s =~ s/ß/ss/g;
    $s =~ s/ı/i/g;
    $s = Unicode::Normalize::NFD($s);
    $s =~ s/\pM//g;
    $s =~ s/[^a-z0-9]+/ /g;
    my @w = grep { length && !$STOP{$_} } split / /, $s;
    # Umschriften angleichen
    s/^umar$/omar/, s/^baital$/baitul/, s/^sulemaniye$/suleymaniye/, s/^aksemsettin$/aksemseddin/,
        s/^mescidi$/mescid/, s/^ahmed$/ahmet/, s/^dzemat$/cemaat/ for @w;
    return join ' ', @w;
}

# Sehr ähnliche Namen: gleiche Kernwörter, eines enthält das andere, oder Editierabstand klein.
sub name_similar {
    my ($a, $b) = map { norm_name($_) } @_;
    return 0 if length($a) < 4 || length($b) < 4;
    return 1 if $a eq $b;
    my $sa = " $a ";
    my $sb = " $b ";
    return 1 if index($sa, $sb) >= 0 || index($sb, $sa) >= 0;
    my ($x, $y) = (lc $a, lc $b);
    $x =~ s/ //g; $y =~ s/ //g;
    my $d = _lev($x, $y);
    my $len = length($x) > length($y) ? length($x) : length($y);
    return $len >= 6 && $d / $len <= 0.15 ? 1 : 0;
}

sub _lev {
    my ($s, $t) = @_;
    my @d = (0 .. length $t);
    for my $i (1 .. length $s) {
        my @n = ($i);
        for my $j (1 .. length $t) {
            my $c = substr($s, $i - 1, 1) eq substr($t, $j - 1, 1) ? 0 : 1;
            my $m = $d[$j - 1] + $c;
            $m = $d[$j] + 1 if $d[$j] + 1 < $m;
            $m = $n[$j - 1] + 1 if $n[$j - 1] + 1 < $m;
            push @n, $m;
        }
        @d = @n;
    }
    return $d[-1];
}

# Polygon als ungeordnete Liste von Kanten (Ray-Casting braucht keine Ringe).
sub prepare_polygon {
    my ($r, $kind) = @_;
    my @edges;
    for my $m (@{ $r->{members} || [] }) {
        next unless $m->{type} eq 'way' && $m->{geometry};
        next unless ($m->{role} // '') =~ /^(outer|inner|)$/;
        my @g = @{ $m->{geometry} };
        for my $i (1 .. $#g) {
            push @edges, [ $g[$i-1]{lat}, $g[$i-1]{lon}, $g[$i]{lat}, $g[$i]{lon} ];
        }
    }
    my $b = $r->{bounds} || {};
    return {
        kind  => $kind,
        name  => $r->{tags}{name} // '',
        edges => \@edges,
        bbox  => [ $b->{minlat}, $b->{minlon}, $b->{maxlat}, $b->{maxlon} ],
    };
}

sub point_in {
    my ($p, $lat, $lon) = @_;
    my $bb = $p->{bbox};
    if (defined $bb->[0]) {
        return 0 if $lat < $bb->[0] || $lat > $bb->[2] || $lon < $bb->[1] || $lon > $bb->[3];
    }
    my $inside = 0;
    for my $e (@{ $p->{edges} }) {
        my ($y1, $x1, $y2, $x2) = @$e;
        next unless ($y1 > $lat) != ($y2 > $lat);
        my $x = $x1 + ($lat - $y1) * ($x2 - $x1) / ($y2 - $y1);
        $inside = !$inside if $lon < $x;
    }
    return $inside;
}

# Nominatim (OpenStreetMap): höchstens eine Anfrage pro Sekunde, eigener User-Agent,
# Ergebnisse werden in data/cache/nominatim.json zwischengespeichert.
my ($CACHE, $LAST);
sub nominatim_search {
    my (%q) = @_;    # street, postalcode, city, country
    my $cfg = settings()->{nominatim};
    my $file = root() . '/data/cache/nominatim.json';
    $CACHE //= -f $file ? read_json($file) : {};
    my $key = join '|', map { "$_=$q{$_}" } sort grep { defined $q{$_} } keys %q;
    return $CACHE->{$key} if exists $CACHE->{$key};

    my $wait = ($cfg->{minIntervalSeconds} // 1.1) - (time - ($LAST // 0));
    sleep $wait if $wait > 0;
    my $url = $cfg->{endpoint} . '?format=jsonv2&addressdetails=1&limit=1&accept-language=de&'
        . join '&', map { "$_=" . _uri($q{$_}) } sort grep { defined $q{$_} } keys %q;
    my ($code, $body) = http_get($url, $cfg->{userAgent});
    $LAST = time;
    die "Nominatim: HTTP $code\n" unless $code eq '200';
    my $res = $JSON->decode($body);
    my $hit = $res->[0];
    $CACHE->{$key} = $hit ? {
        lat => 0 + $hit->{lat}, lon => 0 + $hit->{lon},
        type => $hit->{type}, display => $hit->{display_name},
        address => $hit->{address},
    } : undef;
    mkdir root() . '/data/cache' unless -d root() . '/data/cache';
    write_json($file, $CACHE);
    return $CACHE->{$key};
}

sub _uri {
    my $s = shift;
    utf8::encode($s) if utf8::is_utf8($s);
    $s =~ s/([^A-Za-z0-9\-._~])/sprintf '%%%02X', ord $1/ge;
    return $s;
}

1;
