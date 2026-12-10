Output demo/prove.gif

Require node
Require git

Set Shell "bash"
Set FontSize 18
Set Width 1200
Set Height 640
Set Padding 24
Set Theme "Catppuccin Mocha"
Set TypingSpeed 45ms

Hide
Type "bash demo/setup.sh > /dev/null && export PATH=/tmp/tesna-demo/bin:$PATH TESNA_URL=http://127.0.0.1:4545 TESNA_TOKEN=tsp_demo PS1='$ ' && cd /tmp/tesna-demo/repo && clear"
Enter
Sleep 3s
Show

Type "git log --oneline"
Enter
Sleep 2s

Type "tesna prove"
Enter
Sleep 9s
