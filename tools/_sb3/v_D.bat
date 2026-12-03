@echo off
cd /d "E:\xian-mu\projects\wmc-ui\tools\_sb3"
start "" /wait /b "D:\java21\bin\javaw.exe" -version
echo EXITCODE=%ERRORLEVEL% > "E:\xian-mu\projects\wmc-ui\tools\_sb3\proof.txt"
