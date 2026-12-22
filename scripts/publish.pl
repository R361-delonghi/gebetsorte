#!/usr/bin/perl
# Veröffentlicht den aktuellen Stand auf GitHub Pages – ohne git, über die GitHub-API (gh).
#
#   perl scripts/publish.pl                      # Repository "gebetsorte" des angemeldeten Kontos
#   perl scripts/publish.pl --repo NAME          # anderer Repository-Name
#   perl scripts/publish.pl --nachricht "Text"   # eigene Beschreibung der Änderung
#
# Voraussetzung: gh ist angemeldet (gh auth login). Beim ersten Lauf legt das Skript das
# öffentliche Repository an und schaltet GitHub Pages ein. Jeder Lauf ersetzt den Inhalt
# des Repositorys durch den aktuellen Stand (gelöschte Dateien verschwinden dort auch).
# Nicht veröffentlicht wird, was in .gitignore steht (z. B. hinweise.txt, Screenshots, Caches).
# Als Autor wird die anonyme GitHub-Adresse (…@users.noreply.github.com) eingetragen.
use strict;
use warnings;
use utf8;
use FindBin;
use lib "$FindBin::Bin/lib";
use File::Find;
use File::Temp qw(tempfile);
use MIME::Base64 qw(encode_base64);
use JSON::PP;
use POSIX qw(strftime);
use Gebetsorte qw(root);

binmode STDOUT, ':encoding(UTF-8)';
$| = 1;
my $ROOT = root();
my $JSON = JSON::PP->new->utf8->canonical;
my %opt = (repo => 'gebetsorte', nachricht => 'Aktualisierung ' . strftime('%Y-%m-%d %H:%M', localtime));
for (my $i = 0; $i < @ARGV; $i++) {
    if ($ARGV[$i] =~ /^--(repo|nachricht)$/) { $opt{$1} = $ARGV[++$i] }
}
my $GH = -x "$ENV{HOME}/.local/bin/gh" ? "$ENV{HOME}/.local/bin/gh" : 'gh';

sub api {
    my ($method, $path, $body, $allow_fail) = @_;
    my @cmd = ($GH, 'api', '-X', $method, '-H', 'Accept: application/vnd.github+json', $path);
    my $tmp;
    if ($body) {
        (my $fh, $tmp) = tempfile();
        binmode $fh;
        print $fh $JSON->encode($body);
        close $fh;
        push @cmd, '--input', $tmp;
    }
    open my $p, '-|', @cmd, ($allow_fail ? () : ()) or die "gh nicht gefunden\n";
    local $/;
    my $out = <$p> // '';
    close $p;
    my $ok = $? == 0;
    unlink $tmp if $tmp;
    die "GitHub-API $method $path fehlgeschlagen:\n$out\n" if !$ok && !$allow_fail;
    return $ok ? (length $out ? $JSON->decode($out) : {}) : undef;
}

# --- Konto und Repository ---------------------------------------------------------
my $me = api('GET', 'user');
my ($login, $uid) = ($me->{login}, $me->{id});
my $full = "$login/$opt{repo}";
print "Konto: $login, Repository: $full\n";
my $repo = api('GET', "repos/$full", undef, 1);
if (!$repo) {
    print "Lege öffentliches Repository an …\n";
    $repo = api('POST', 'user/repos', {
        name => $opt{repo}, description => 'Gebetsorte Berlin – Karte der Moscheen und Gebetsräume (PWA)',
        homepage => "https://" . lc($login) . ".github.io/$opt{repo}/",
        private => JSON::PP::false, auto_init => JSON::PP::true, has_wiki => JSON::PP::false,
    });
    sleep 3;
}
my $branch = $repo->{default_branch} || 'main';

# --- Dateien sammeln (ohne .gitignore-Einträge) -------------------------------------
my @ignore;
if (open my $gi, '<:encoding(UTF-8)', "$ROOT/.gitignore") {
    while (<$gi>) {
        chomp; s/\s+$//;
        next if !length || /^#/;
        my $re = quotemeta $_;
        $re =~ s/\\\*/[^\/]*/g;
        $re = $re =~ s{\\/$}{} ? "(^|/)$re/" : "(^|/)$re\$";
        push @ignore, qr/$re/;
    }
}
my @files;
find({ no_chdir => 1, wanted => sub {
    return unless -f $_;
    (my $rel = $File::Find::name) =~ s{^\Q$ROOT\E/}{};
    return if $rel =~ m{(^|/)(\.git/|\.DS_Store$)} || grep { $rel =~ $_ } @ignore;
    push @files, $rel;
} }, $ROOT);
@files = sort @files;
printf "%d Dateien werden hochgeladen …\n", scalar @files;

# --- Blobs, Baum, Commit ---------------------------------------------------------------
my @tree;
for my $f (@files) {
    open my $fh, '<:raw', "$ROOT/$f" or die "$f: $!";
    local $/;
    my $data = <$fh>;
    close $fh;
    my $blob = api('POST', "repos/$full/git/blobs", { content => encode_base64($data, ''), encoding => 'base64' });
    push @tree, { path => $f, mode => (-x "$ROOT/$f" ? '100755' : '100644'), type => 'blob', sha => $blob->{sha} };
    print '.';
}
print "\n";
my $ref = api('GET', "repos/$full/git/ref/heads/$branch");
my $parent = $ref->{object}{sha};
my $tree = api('POST', "repos/$full/git/trees", { tree => \@tree });
my $parent_commit = api('GET', "repos/$full/git/commits/$parent");
if ($parent_commit->{tree}{sha} eq $tree->{sha}) {
    print "Keine Änderungen – nichts zu veröffentlichen.\n";
} else {
    my $who = { name => $login, email => "$uid+$login\@users.noreply.github.com", date => strftime('%Y-%m-%dT%H:%M:%SZ', gmtime) };
    my $commit = api('POST', "repos/$full/git/commits", { message => $opt{nachricht}, tree => $tree->{sha}, parents => [$parent], author => $who, committer => $who });
    api('PATCH', "repos/$full/git/refs/heads/$branch", { sha => $commit->{sha} });
    print "Hochgeladen: Commit ", substr($commit->{sha}, 0, 7), "\n";
}

# --- GitHub Pages einschalten (einmalig) ------------------------------------------------
my $pages = api('GET', "repos/$full/pages", undef, 1);
if (!$pages) {
    print "Schalte GitHub Pages ein …\n";
    $pages = api('POST', "repos/$full/pages", { source => { branch => $branch, path => '/' } });
    api('PUT', "repos/$full/pages", { https_enforced => JSON::PP::true }, 1);
}
my $url = $pages->{html_url} || "https://" . lc($login) . ".github.io/$opt{repo}/";
print "Adresse: $url\n";
print "Hinweis: GitHub braucht nach dem Hochladen meist 1–2 Minuten, bis die neue Version online ist.\n";
