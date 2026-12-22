#!/usr/bin/perl
# Kleiner lokaler Webserver für die App (nur Perl, keine Installation nötig).
#
#   perl scripts/serve.pl            # http://localhost:8000
#   perl scripts/serve.pl 8080       # anderer Port
#
# Lauscht nur auf diesem Rechner (127.0.0.1). Beenden mit Ctrl+C.
use strict;
use warnings;
use IO::Socket::INET;
use File::Basename qw(dirname);
use File::Spec;
use Cwd qw(abs_path);

my $port = shift // 8000;
my $root = abs_path(File::Spec->catdir(dirname(__FILE__), '..'));
my %mime = (
  html => 'text/html; charset=utf-8', css => 'text/css; charset=utf-8',
  js => 'text/javascript; charset=utf-8', json => 'application/json; charset=utf-8',
  webmanifest => 'application/manifest+json', svg => 'image/svg+xml',
  png => 'image/png', ico => 'image/x-icon', txt => 'text/plain; charset=utf-8',
);

my $server = IO::Socket::INET->new(
  LocalAddr => '127.0.0.1', LocalPort => $port, Listen => 32, ReuseAddr => 1, Proto => 'tcp',
) or die "Port $port ist belegt oder nicht verfügbar: $!\n";
$SIG{PIPE} = 'IGNORE';
print "Gebetsorte läuft auf http://localhost:$port  (Beenden: Ctrl+C)\n";

while (my $c = $server->accept) {
  $c->autoflush(1);
  my $req = <$c> // next;
  my %h;
  while (my $line = <$c>) { last if $line =~ /^\r?\n$/; $h{lc $1} = $2 if $line =~ /^([^:]+):\s*(.*?)\r?$/; }
  my ($method, $target) = $req =~ m{^(GET|HEAD)\s+(\S+)} or do { reply($c, 405, 'text/plain', 'Method Not Allowed'); next };
  my $path = (split /[?#]/, $target)[0];
  $path =~ s/%([0-9A-Fa-f]{2})/chr hex $1/ge;
  $path .= 'index.html' if $path =~ m{/$};
  my $file = abs_path("$root$path");
  if (!$file || index($file, "$root/") != 0 || !-f $file || $path =~ m{/\.}) {
    reply($c, 404, 'text/plain; charset=utf-8', "Nicht gefunden: $path");
    next;
  }
  my ($ext) = $file =~ /\.(\w+)$/;
  open my $fh, '<:raw', $file or do { reply($c, 500, 'text/plain', 'Fehler'); next };
  local $/; my $body = <$fh>; close $fh;
  reply($c, 200, $mime{lc($ext // '')} // 'application/octet-stream', $method eq 'HEAD' ? '' : $body, length $body);
  printf "%s %s\n", $method, $path;
}

sub reply {
  my ($c, $code, $type, $body, $len) = @_;
  my %txt = (200 => 'OK', 404 => 'Not Found', 405 => 'Method Not Allowed', 500 => 'Internal Server Error');
  print $c "HTTP/1.1 $code $txt{$code}\r\nContent-Type: $type\r\nContent-Length: " . ($len // length $body) .
    "\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n$body";
  close $c;
}
