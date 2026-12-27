"""A small kernel of a language that the extension has no code for."""

import subprocess
import uuid
from typing import ClassVar

from ipykernel.kernelapp import IPKernelApp
from ipykernel.kernelbase import Kernel


class BashKernel(Kernel):
    implementation = "bash_kernel"
    implementation_version = "1.0"
    banner = "Bash"
    language_info: ClassVar = {"name": "bash", "mimetype": "text/x-sh", "file_extension": ".sh"}

    def __init__(self, **options):
        super().__init__(**options)
        # All cells run in one process, so that they share their variables.
        self._bash = subprocess.Popen(
            ["bash", "--norc"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )

    def do_execute(self, code, silent, *_, **__):
        output, status = self._run(code)
        if output and not silent:
            self.send_response(self.iopub_socket, "stream", {"name": "stdout", "text": output})
        reply = {"execution_count": self.execution_count}
        if status == "0":
            return {"status": "ok", "payload": [], "user_expressions": {}, **reply}
        error = {"ename": "Error", "evalue": f"exit status {status}", "traceback": [output]}
        self.send_response(self.iopub_socket, "error", error)
        return {"status": "error", **error, **reply}

    def _run(self, code):
        """The output of the code and its exit status."""
        end = uuid.uuid4().hex
        self._bash.stdin.write(f"{code}\necho {end}$?\n")
        self._bash.stdin.flush()
        output = ""
        while end not in output:
            output += self._bash.stdout.readline()
        output, status = output.split(end)
        return output, status.strip()


if __name__ == "__main__":
    IPKernelApp.launch_instance(kernel_class=BashKernel)
