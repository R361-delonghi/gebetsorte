#!/usr/bin/perl
# Erzeugt die PNG-App-Icons (ohne Zusatzprogramme): perl scripts/make-icons.pl
use strict; use warnings;
use Compress::Zlib qw(compress crc32);
use File::Basename qw(dirname);

my $dir = dirname(__FILE__) . '/../icons';
my @bg = (0x2f, 0x6f, 0x5e); my @fg = (0xf6, 0xf4, 0xef);

sub inside_pin {    # Koordinaten im 512er-Raster
  my ($x, $y) = @_;
  return 0 if ($x-256)**2 + ($y-214)**2 <= 46**2;                 # Loch
  return 1 if ($x-256)**2 + ($y-216)**2 <= 126**2;                # Kopf
  if ($y >= 260 && $y <= 420) {                                   # Spitze
    my $half = 112 * (420 - $y) / 160;
    return 1 if abs($x - 256) <= $half;
  }
  return 0;
}
sub inside_rrect {
  my ($x, $y, $r) = @_;
  my $cx = $x < $r ? $r : $x > 512-$r ? 512-$r : $x;
  my $cy = $y < $r ? $r : $y > 512-$r ? 512-$r : $y;
  return ($x-$cx)**2 + ($y-$cy)**2 <= $r**2;
}
sub png {
  my ($file, $size, %o) = @_;
  my $ss = 4; my $raw = '';
  for my $py (0 .. $size-1) {
    $raw .= "\0";
    for my $px (0 .. $size-1) {
      my ($bgc, $fgc) = (0, 0);
      for my $sy (0 .. $ss-1) { for my $sx (0 .. $ss-1) {
        my $x = ($px + ($sx+.5)/$ss) * 512 / $size;
        my $y = ($py + ($sy+.5)/$ss) * 512 / $size;
        next if $o{rounded} && !inside_rrect($x, $y, 112);
        my ($ix, $iy) = (256 + ($x-256)/$o{scale}, 256 + ($y-256)/$o{scale});
        if (inside_pin($ix, $iy)) { $fgc++ } else { $bgc++ }
      }}
      my $n = $ss*$ss; my $a = ($bgc + $fgc) / $n;
      my @c = map { $a ? int(($bg[$_]*$bgc + $fg[$_]*$fgc) / ($bgc+$fgc) + .5) : 0 } 0..2;
      $raw .= pack('C4', @c, int($a*255 + .5));
    }
  }
  my $chunk = sub { my ($t, $d) = @_; pack('N', length $d) . $t . $d . pack('N', crc32($t . $d)) };
  open my $fh, '>:raw', "$dir/$file" or die $!;
  print $fh "\x89PNG\r\n\x1a\n", $chunk->('IHDR', pack('NNCCCCC', $size, $size, 8, 6, 0, 0, 0)),
    $chunk->('IDAT', compress($raw)), $chunk->('IEND', '');
  close $fh; print "icons/$file\n";
}
png('icon-192.png', 192, rounded => 1, scale => 1);
png('icon-512.png', 512, rounded => 1, scale => 1);
png('icon-maskable-512.png', 512, rounded => 0, scale => 0.78);
png('apple-touch-icon.png', 180, rounded => 0, scale => 0.85);
