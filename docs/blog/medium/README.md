# Images for Medium, in article order

1. `01-blog-agent-basics.png`  
   Caption: The model only asks for a tool. The application runs it and sends the result back to the model.

2. `02-blog-temporal-replay.png`  
   Caption: The Temporal service keeps the history. A new worker reuses recorded results and retries the activity that never reported one.

3. `03-blog-agent-loop.png`  
   Caption: generateText stays the same. The highlighted steps are what the integration adds around it.

4. `04-blog-where-vault-fits.png`  
   Caption: The MCP server gets a credential from Vault for each tool call and revokes it before returning

5. `05-blog-lifetimes.png`  
   Caption: The workflow can outlive the worker and the individual credentials it uses

6. `06-playground-access-denied.png`  
   Caption: The approval was recorded while no worker was running, the workflow resumed, and Vault refused the credential

7. `07-blog-commit-window.png`  
   Caption: The retry fails, and the workflow reads the record saved with the refund before deciding the outcome
