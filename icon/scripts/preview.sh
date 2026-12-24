#!/bin/sh
set -e
cd icon/motion
ffmpeg -v error -y -i prores/intro-light.mov -i prores/focus-white.mov -i prores/assemble-dark.mov -i prores/intro-dark.mov -filter_complex '
color=c=0xfdfdfd:s=1920x1080:r=30:d=2.4,format=rgb24[bg1];
color=c=0x222225:s=1920x1080:r=30:d=3.2,format=rgb24[bg2];
color=c=0x131316:s=1920x1080:r=30:d=1.6,format=rgb24[bg3];
color=c=0x131316:s=1920x1080:r=30:d=2.4,format=rgb24[bg4];
[0:v]scale=1280:400,format=rgba[l];
[1:v]scale=560:560,format=rgba[f];
[2:v]scale=560:560,format=rgba[m];
[3:v]scale=1280:400,format=rgba[d];
[bg1][l]overlay=format=rgb:shortest=1:x=(W-w)/2:y=(H-h)/2[a];
[bg2][f]overlay=format=rgb:shortest=1:x=(W-w)/2:y=(H-h)/2[b];
[bg3][m]overlay=format=rgb:shortest=1:x=(W-w)/2:y=(H-h)/2[c];
[bg4][d]overlay=format=rgb:shortest=1:x=(W-w)/2:y=(H-h)/2[e];
[a][b][c][e]concat=n=4:v=1:a=0,format=yuv420p[out]' -map '[out]' -c:v libx264 -preset fast -crf 15 -movflags +faststart 'preview.mp4'
ffmpeg -v error -y -i 'preview.mp4' -filter_complex 'fps=20,scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=112[p];[b][p]paletteuse=dither=none' -loop 0 'preview.gif'
